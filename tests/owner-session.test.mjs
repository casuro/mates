import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import * as ownerSession from "../apps/web/convex/ownerSession.ts";
import { TOKEN_AUDIENCE, TOKEN_ISSUER, owner } from "../apps/web/convex/lib/ownerToken.ts";
import { SESSION_MS } from "../apps/web/convex/lib/signInAccounts.ts";
import { backend } from "./events-reads-db.mjs";

// Signing in with a password (convex/ownerSession.ts) on a server set up with
// SERVER_PASSWORD: what opens a session, what ends it, and how many wrong
// passwords there may be.

const { TRIES } = ownerSession;
const SECRET = "server-secret";
const START = Date.parse("2026-12-28T12:00:00Z");
const MINUTE = 60_000;
/** As scripts/self-host-setup.mjs writes it, with fewer rounds. */
const hashed = (password) => {
  const salt = randomBytes(16);
  return `pbkdf2-sha256:1000:${salt.toString("hex")}:${pbkdf2Sync(password, salt, 1000, 32, "sha256").toString("hex")}`;
};
const NAMES = ["SERVER_PASSWORD_HASH", "SERVER_TOKEN_KEY", "FLUE_AGENT_SECRET", "OWNER_NAME", "OWNER_EMAIL", "NEXT_PUBLIC_BASE_APP_URL"];

let saved, world, publicKey, fewer;
beforeEach(async () => {
  // Nor does looking at the password of nobody take the rounds it takes on a server, but where they are counted.
  const { deriveBits } = crypto.subtle;
  fewer = spyOn(crypto.subtle, "deriveBits").mockImplementation((how, ...rest) => deriveBits.call(crypto.subtle, { ...how, iterations: Math.min(how.iterations, 1000) }, ...rest));
  saved = NAMES.map((name) => process.env[name]);
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  publicKey = pair.publicKey;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  Object.assign(process.env, {
    SERVER_PASSWORD_HASH: hashed("the right password"),
    SERVER_TOKEN_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d, kid: "key-1" }),
    FLUE_AGENT_SECRET: SECRET,
    NEXT_PUBLIC_BASE_APP_URL: "https://mates.example.com",
  });
  delete process.env.OWNER_NAME;
  delete process.env.OWNER_EMAIL;
  setSystemTime(START);
  world = backend();
});
afterEach(() => {
  fewer.mockRestore();
  setSystemTime();
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
});

const EMAIL = "owner@mates.example.com";
const open = (password, from = "10.0.0.1", secret = SECRET, device = "Browser", email = EMAIL) => ownerSession.open._handler(world.action, { secret, email, password, from, device });
const token = (session) => ownerSession.token._handler(world.action, { session });
const later = (ms) => setSystemTime(Date.now() + ms);

test("the password opens a session, of which only a hash is stored", async () => {
  const { session } = await open("the right password");
  expect(session).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(world.tables.ownerSessions)).not.toContain(session);
  expect(await open("the right passworD")).toEqual({ refused: "wrong" });
  expect(await open("")).toEqual({ refused: "wrong" });
  await expect(open("the right password", "10.0.0.1", "another")).rejects.toThrow();
});

test("the password alone opens nothing, and who is not here takes as long to refuse", async () => {
  fewer.mockRestore();
  process.env.SERVER_PASSWORD_HASH = `pbkdf2-sha256:600000:00ff:${pbkdf2Sync("the right password", Buffer.from("00ff", "hex"), 600_000, 32, "sha256").toString("hex")}`;
  const work = spyOn(crypto.subtle, "deriveBits");
  try {
    const rounds = async (password, email) => { work.mockClear(); const said = await open(password, "10.0.0.1", SECRET, "Browser", email); return [said, work.mock.calls.map(([{ iterations }]) => iterations)]; };
    const no = [{ refused: "wrong" }, [600_000]];
    expect(await rounds("the wrong password", EMAIL)).toEqual(no);
    expect(await rounds("the wrong password", "nobody@example.com")).toEqual(no);
    expect(await rounds("the right password", "")).toEqual(no);
    expect(await rounds("the right password", "nobody@example.com")).toEqual(no);
    expect(await rounds("the right password", ` ${EMAIL.toUpperCase()} `)).toEqual([{ session: expect.any(String) }, [600_000]]);
  } finally { work.mockRestore(); }
  expect(JSON.parse(ownerSession.open.exportArgs()).value.email.optional).toBe(false);
});

test("a session gives a signed token for the owner, good for an hour", async () => {
  const { session } = await open("the right password");
  const given = await token(session);
  const [head, body, signature] = given.token.split(".");
  const read = (part) => JSON.parse(Buffer.from(part, "base64url").toString());
  expect(read(head)).toEqual({ alg: "ES256", typ: "JWT", kid: "key-1" });
  expect(read(body)).toEqual({ iss: TOKEN_ISSUER, aud: TOKEN_AUDIENCE, sub: "owner", sid: world.tables.ownerSessions[0]._id, iat: START / 1000, exp: START / 1000 + 3600, name: "Owner", givenName: "Owner", email: "owner@mates.example.com", emailVerified: true });
  expect(given.expiresAt).toBe(START + 60 * MINUTE);
  expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, Buffer.from(signature, "base64url"), new TextEncoder().encode(`${head}.${body}`))).toBe(true);
  for (const none of ["", "0".repeat(64), given.token]) expect(await token(none)).toBeNull();
});

test("each device has a session of its own, with its name", async () => {
  await open("the right password");
  const { session } = await open("the right password", "10.0.0.1", SECRET, " Vera's Mac ");
  expect(world.tables.ownerSessions.map((row) => row.device)).toEqual(["Browser", "Vera's Mac"]);
  await ownerSession.close._handler(world.execution(), { session });
  expect(world.tables.ownerSessions.map((row) => row.device)).toEqual(["Browser"]);
});

test("the owner is called what the settings say", () => {
  Object.assign(process.env, { OWNER_NAME: " Noor  de Wit ", OWNER_EMAIL: "Noor@Example.com" });
  expect(owner()).toEqual({ id: "owner", firstName: "Noor", lastName: "de Wit", email: "noor@example.com" });
});

test("a session ends when signed out, and after a month unused", async () => {
  const [one, two] = [await open("the right password"), await open("the right password")].map((o) => o.session);
  await ownerSession.close._handler(world.execution(), { session: one });
  expect(await token(one)).toBeNull();
  later(SESSION_MS - MINUTE);
  expect(await token(two)).not.toBeNull(); // used, so it goes on
  later(SESSION_MS - MINUTE);
  expect(await token(two)).not.toBeNull();
  later(SESSION_MS + MINUTE);
  expect(await token(two)).toBeNull();
});

const guess = async (address, email = EMAIL) => open("nope", address, SECRET, "Browser", email);
/** Wrong passwords at the account, each from another address, as fast as the server takes them. */
async function attack(tries) {
  for (let i = 0; i < tries; i++) {
    const said = await guess(`10.1.${i >> 8}.${i & 255}`);
    if (said.refused === "wait") { later(said.waitMs); await guess(`10.1.${i >> 8}.${i & 255}`); }
  }
}

test("too many wrong passwords from one address wait, the right one included, and others do not", async () => {
  for (let i = 0; i < TRIES.few.most; i++) expect(await guess("10.0.0.1", `person${i}@example.com`)).toEqual({ refused: "wrong" });
  expect(await open("the right password")).toEqual({ refused: "wait", waitMs: TRIES.few.ms });
  later(5 * MINUTE);
  expect(await open("the right password")).toEqual({ refused: "wait", waitMs: TRIES.few.ms - 5 * MINUTE }); // waiting is not made longer
  expect(await open("the right password", "10.0.0.2")).toHaveProperty("session");
  later(TRIES.few.ms);
  expect(await open("the right password")).toHaveProperty("session");
});

test("the right password takes back the tries before it", async () => {
  for (let round = 0; round < 3; round++) {
    for (let i = 1; i < TRIES.few.most; i++) expect(await open("nope")).toEqual({ refused: "wrong" });
    expect(await open("the right password")).toHaveProperty("session");
  }
});

test("nothing is counted for the whole server: guesses at others keep nobody out", async () => {
  for (let i = 0; i < 300; i++) expect(await ownerSession.claimTry._handler(world.execution(), { from: `10.1.${i >> 8}.${i & 255}`, email: `person${i}@example.com` })).toBe(0);
  expect(await open("the right password", "10.2.0.1")).toHaveProperty("session");
});

test("guesses at one account wait longer each time, from any address, and never more than a minute", async () => {
  const { free, first, longest } = TRIES.account;
  for (let i = 0; i < free; i++) expect(await guess(`10.1.0.${i}`)).toEqual({ refused: "wrong" });
  const waits = [];
  for (let i = 0; i < 10; i++) {
    const { waitMs } = await guess(`10.2.0.${i}`);
    expect(await guess("10.3.0.1", " OWNER@mates.example.com ")).toEqual({ refused: "wait", waitMs }); // asking makes it no longer
    waits.push(waitMs);
    later(waitMs);
    expect(await guess(`10.2.0.${i}`)).toEqual({ refused: "wrong" });
  }
  expect(waits.slice(0, 4)).toEqual([first, 2 * first, 4 * first, 8 * first]);
  expect(waits.at(-1)).toBe(longest);
  later(longest);
  expect(await open("the right password", "10.4.0.1")).toHaveProperty("session");
});

test("an account nobody has is counted the same, so the wait does not say who is here", async () => {
  const waits = async (email) => { const said = []; for (let i = 0; i < 7; i++) said.push(await guess(`10.5.0.${i}`, email)); return said; };
  const here = await waits(EMAIL);
  world = backend();
  expect(await waits("nobody@example.com")).toEqual(here);
});

test("a device that signed in before is stopped by its own wrong passwords only", async () => {
  const known = (password, device = "a".repeat(32)) => ownerSession.open._handler(world.action, { secret: SECRET, email: EMAIL, password, from: "10.1.0.1", device: "Browser", known: device });
  await attack(40);
  for (let i = 0; i < TRIES.few.most; i++) await guess("10.1.0.1", `person${i}@example.com`);
  expect(await open("the right password", "10.1.0.1")).toMatchObject({ refused: "wait" });
  expect(await known("the right password")).toHaveProperty("session");
  for (let i = 0; i < TRIES.few.most; i++) expect(await known("nope")).toEqual({ refused: "wrong" });
  expect(await known("the right password")).toEqual({ refused: "wait", waitMs: TRIES.few.ms });
  expect(await known("the right password", "b".repeat(32))).toHaveProperty("session");
});

test("no word a caller sends is taken for another count, and old rows, doubled ones too, are in nobody's way", async () => {
  world.tables.ownerSignInTries = [];
  const old = { count: 100, until: Date.now() + 60 * MINUTE };
  for (const from of ["*", "*", "10.0.0.1"]) await world.execution().db.insert("ownerSignInTries", { from, ...old });
  expect(await open("the right password", "*")).toHaveProperty("session");
  expect(await open("the right password", "10.0.0.1")).toHaveProperty("session");
  expect(await open("the right password", "")).toHaveProperty("session"); // not known: only the account counts
  later(61 * MINUTE);
  await guess("10.0.0.3");
  expect(world.tables.ownerSignInTries.map((row) => row.from).sort()).toEqual([expect.stringMatching(/^account:[0-9a-f]{64}$/), "address:10.0.0.3"]);
});

test("without a password anywhere nobody gets in", async () => {
  delete process.env.SERVER_PASSWORD_HASH;
  expect(await open("")).toEqual({ refused: "wrong" });
  expect(await open("the right password")).toEqual({ refused: "wrong" });
  expect(world.tables.users ?? []).toEqual([]);
});

test("the setup step wants the email that goes with SERVER_PASSWORD, and says so before it does anything", async () => {
  const setup = async (more) => {
    const child = spawn("node", [new URL("../apps/web/scripts/self-host-setup.mjs", import.meta.url).pathname], { env: { PATH: process.env.PATH, ...more }, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });
    return { status: await new Promise((done) => child.on("close", done)), stderr };
  };
  const PASSWORD = { SERVER_PASSWORD: "the right password" };
  const [without, wrong, ...others] = await Promise.all([PASSWORD, { ...PASSWORD, OWNER_EMAIL: "noor" }, { ...PASSWORD, OWNER_EMAIL: "noor@example.com" }, {}].map(setup));
  expect([without.status, without.stderr]).toEqual([1, expect.stringContaining("OWNER_EMAIL is not set. SERVER_PASSWORD needs it")]);
  expect(wrong.stderr).toContain("OWNER_EMAIL is not an email address");
  // With both, or neither, it goes on to what else is missing.
  for (const other of others) expect(other.stderr).toContain("CONVEX_SELF_HOSTED_URL is not set");
});
