// Prepares a self-hosted Convex backend for Mates. Run on the first start and
// on every upgrade; running it again changes nothing that is already right.
//
//   node scripts/self-host-setup.mjs             set up, then deploy functions
//   node scripts/self-host-setup.mjs admin-key   print the dashboard's key
//   node scripts/self-host-setup.mjs reset-admin print a link that lets the first admin choose another password
//
// It waits for the backend, makes an admin key from the instance's name and
// secret, makes the key that signs people in, copies the settings below to
// the backend and deploys the functions. While nobody is on the server yet it
// prints a one-time password, another one each time it runs, which the first
// admin signs in with in the browser. With SERVER_PASSWORD and OWNER_EMAIL set
// those are what the first admin signs in with, and there is no one-time
// password. Of the rest only that email is printed.
import { execFileSync, spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, generateKeyPairSync, pbkdf2Sync, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// What the functions read. Convex functions do not see a container's
// environment, so each one is set on the backend itself.
const REQUIRED = ["NEXT_PUBLIC_BASE_APP_URL", "FLUE_EVAL_URL", "FLUE_ACCESS_TOKEN", "FLUE_AGENT_SECRET", "OPENROUTER_API_KEY", "AI_KEY_ENC_SECRET"];
const OPTIONAL = [
  "OWNER_NAME", "OWNER_EMAIL", "NEXT_PUBLIC_SUPPORT_EMAIL", "NEXT_PUBLIC_PRIVACY_URL", "OPENAI_API_KEY", "ARTIFICIAL_ANALYSIS_API_KEY",
  "RESEND_API_KEY", "EMAIL_FROM", "TELEGRAM_BOT_USERNAME", "FIRECRAWL_API_KEY", "PRIVATE_NOTIFICATIONS",
  "SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "GOOGLE_MATE_CLIENT_ID", "GOOGLE_MATE_CLIENT_SECRET",
  "GITHUB_MATE_CLIENT_ID", "GITHUB_MATE_CLIENT_SECRET", "GITHUB_MATE_APP_ID", "GITHUB_MATE_APP_PRIVATE_KEY",
  "PHONE_CARRIER", "PHONE_CALL_ROUTE", "TELNYX_API_KEY", "TELNYX_SIP_CONNECTION_ID", "TELNYX_OPENAI_APP_ID",
];

const env = process.env;
const fail = (message) => {
  console.error(`[setup] ${message}`);
  process.exit(1);
};
const need = (name) => env[name]?.trim() || fail(`${name} is not set`);

function adminKey() {
  const secret = need("INSTANCE_SECRET");
  if (!/^[0-9a-f]{64}$/i.test(secret)) fail("INSTANCE_SECRET must be 64 hex characters (openssl rand -hex 32)");
  try {
    return execFileSync("generate_key", [need("INSTANCE_NAME"), secret], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return fail("the admin key could not be made");
  }
}

async function waitForBackend(url) {
  const until = Date.now() + 5 * 60_000;
  while (Date.now() < until) {
    const up = await fetch(`${url}/version`, { signal: AbortSignal.timeout(5_000) }).then((r) => r.ok, () => false);
    if (up) return;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  fail(`the Convex backend did not answer at ${url}`);
}

/** What the backend already holds under this name, or nothing. Never printed. */
function stored(name, cliEnv) {
  const { status, stdout } = spawnSync(process.execPath, ["node_modules/convex/bin/main.js", "env", "get", name], { encoding: "utf8", env: cliEnv });
  return status === 0 ? stdout.trim() : "";
}

/** The key that signs the tokens people carry, made once, and its public half, which the backend checks them with. */
function tokenKey(had) {
  const jwk = had ? JSON.parse(had) : { ...generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid: randomUUID() };
  const open = createPublicKey(createPrivateKey({ key: jwk, format: "jwk" })).export({ format: "jwk" });
  const jwks = JSON.stringify({ keys: [{ ...open, kid: jwk.kid, use: "sig", alg: "ES256" }] });
  if (!had) console.log("[setup] made the key that signs people in");
  return [["SERVER_TOKEN_KEY", JSON.stringify(jwk)], ["SERVER_TOKEN_JWKS", `data:text/plain;charset=utf-8;base64,${Buffer.from(jwks).toString("base64")}`]];
}

const ROUNDS = 600_000;
const hashOf = (password, salt, rounds) => pbkdf2Sync(password, salt, rounds, 32, "sha256");

/** A password as convex/lib/ownerPassword.ts reads it. */
function hashed(password) {
  const salt = randomBytes(16);
  return `pbkdf2-sha256:${ROUNDS}:${salt.toString("hex")}:${hashOf(password, salt, ROUNDS).toString("hex")}`;
}

/** The hash of SERVER_PASSWORD, or nothing without one. The one there stays while the password is the same, or is no longer given. */
function passwordHash(password, had) {
  const [, rounds, salt, hash] = /^pbkdf2-sha256:(\d+):([0-9a-f]+):([0-9a-f]{64})$/.exec(had) ?? [];
  if (!password) return hash ? had : "";
  if (password.length < 12) fail("SERVER_PASSWORD must have 12 characters or more");
  if (hash && timingSafeEqual(hashOf(password, Buffer.from(salt, "hex"), Number(rounds)), Buffer.from(hash, "hex"))) return had;
  return hashed(password);
}

/** Four groups of five, without the letters and digits that look alike: 99 bits. */
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const oneTimePassword = () => Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join("")).join("-");

function quoted(name, value) {
  const mark = ["'", '"', "`"].find((m) => !value.includes(m));
  return mark ? `${name}=${mark}${value}${mark}` : fail(`${name} holds every kind of quote mark`);
}

/** Settings set before and since taken out of .env leave the backend too. */
function removeUnset(cliEnv) {
  const { status, stdout } = spawnSync(process.execPath, ["node_modules/convex/bin/main.js", "env", "list"], { encoding: "utf8", env: cliEnv });
  if (status !== 0) fail("convex env list failed");
  const there = new Set([...stdout.matchAll(/^([A-Z][A-Z0-9_]*)(?==|\s*$)/gm)].map((line) => line[1]));
  for (const name of OPTIONAL) if (there.has(name) && !env[name]?.trim()) convex(["env", "remove", name], cliEnv);
}

function convex(args, cliEnv, optional = false) {
  const { status } = spawnSync(process.execPath, ["node_modules/convex/bin/main.js", ...args], { stdio: "inherit", env: cliEnv });
  if (status === 0) return;
  if (!optional) fail(`convex ${args.slice(0, 2).join(" ")} failed`);
  console.warn(`[setup] convex ${args.slice(0, 2).join(" ")} failed; carrying on`);
}

/** Runs a function and gives what it returned, which is not shown. */
function ask(name, cliEnv) {
  const { status, stdout } = spawnSync(process.execPath, ["node_modules/convex/bin/main.js", "run", name], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], env: cliEnv });
  if (status !== 0) fail(`convex run ${name} failed`);
  return JSON.parse(stdout.trim() || "null");
}

/** Sets values on the backend by a file, so that none shows in a command line. */
function setAll(settings, cliEnv) {
  const folder = mkdtempSync(join(tmpdir(), "setup-"));
  try {
    const file = join(folder, "settings.env");
    writeFileSync(file, settings.map(([name, value]) => quoted(name, value)).join("\n"), { mode: 0o600 });
    convex(["env", "set", "--from-file", file, "--force"], cliEnv);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[2] === "admin-key") {
  console.log(adminKey());
  process.exit(0);
}

// Signing in takes both, so a password whose email nobody knows opens nothing.
if (process.argv[2] !== "reset-admin" && env.SERVER_PASSWORD?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.OWNER_EMAIL?.trim() ?? "")) {
  fail(`${env.OWNER_EMAIL?.trim() ? "OWNER_EMAIL is not an email address" : "OWNER_EMAIL is not set"}. SERVER_PASSWORD needs it: the first admin signs in with both. Set OWNER_EMAIL, or take SERVER_PASSWORD out if you have signed in to this server before or want a one-time password instead`);
}

const url = need("CONVEX_SELF_HOSTED_URL").replace(/\/+$/, "");
const cliEnv = { ...env, CONVEX_SELF_HOSTED_URL: url, CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey() };
for (const name of ["CONVEX_DEPLOYMENT", "CONVEX_DEPLOY_KEY"]) delete cliEnv[name];

if (process.argv[2] === "reset-admin") {
  const token = ask("ownerHome:resetAdmin", cliEnv);
  if (!token) fail("nobody is on this server yet: sign in with the one-time password");
  console.log(`${need("NEXT_PUBLIC_BASE_APP_URL").replace(/\/+$/, "")}/new-password/${token}`);
  process.exit(0);
}

const settings = REQUIRED.map((name) => [name, need(name)]);
for (const name of OPTIONAL) if (env[name]?.trim()) settings.push([name, env[name].trim()]);

await waitForBackend(url);

const had = stored("SERVER_PASSWORD_HASH", cliEnv);
const hash = passwordHash(env.SERVER_PASSWORD?.trim(), had);
if (hash) settings.push(["SERVER_PASSWORD_HASH", hash]);
settings.push(...tokenKey(stored("SERVER_TOKEN_KEY", cliEnv)));
// The settings go first: the deploy reads the public key from them.
setAll(settings, cliEnv);
removeUnset(cliEnv);
convex(["deploy", "--yes"], cliEnv);
// Whoever is here moves over to an account of their own, once.
const { started, made } = ask("ownerHome:ensure", cliEnv);
if (started && !made && hash !== had) console.warn("[setup] SERVER_PASSWORD is not read any more: the first admin has a password of their own. To change it, run this script with reset-admin");
if (made) console.log(`[setup] the first admin signs in with ${made} and SERVER_PASSWORD`);
let oneTime;
if (started) {
  if (stored("ONE_TIME_PASSWORD_HASH", cliEnv)) convex(["env", "remove", "ONE_TIME_PASSWORD_HASH"], cliEnv, true);
} else {
  oneTime = oneTimePassword();
  setAll([["ONE_TIME_PASSWORD_HASH", hashed(oneTime)]], cliEnv);
}
// The model list is otherwise filled by a daily job.
convex(["run", "ai/models:sync"], cliEnv, true);
console.log("[setup] done");
// Last, where it is found.
if (oneTime) console.log(`\n[setup] Open ${need("NEXT_PUBLIC_BASE_APP_URL")} and sign in with this one-time password:\n\n    ${oneTime}\n`);
