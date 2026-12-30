import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "../glue";
import { PRODUCT_NAME } from "../instance";

// The check an app passes before it opens to anyone. A model reads the published version's code and a picture
// of its first page and answers pass or doubt, with its reasons. A doubt is
// not a refusal: a person at Casuro looks (convex/microApps/publicApps.ts).
// Anything that goes wrong here is a doubt too, never a pass.
//
// Runs on the Flue host, not in a sandbox: it only reads files, with git,
// out of the app's repository bundle, and never runs the app's code.

export const LAUNCH_CHECK_MODEL = process.env.LAUNCH_CHECK_MODEL?.trim() || "google/gemini-3.7-flash";
const COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
// What the model reads of the code, at most: the app's own files, not the
// starter's stock components or anything generated.
const MAX_SOURCE_CHARS = 160_000;
const MAX_FILE_CHARS = 24_000;
const TEXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".css", ".json", ".sql", ".md"]);
const SKIPPED = [/^src\/components\/ui\//, /^drizzle\/meta\//, /(^|\/)(package-lock\.json|bun\.lock)$/, /^public\//, /^\.next\//, /(^|\/)node_modules\//];

export type LaunchVerdict = { verdict: "pass" | "doubt"; reasons: string[] };

export const LAUNCH_CHECK_PROMPT = `You review a small web app before it is opened to the public on ${PRODUCT_NAME}, a platform where people build internal tools and simple public sites with an AI builder. You see its code and a picture of its first page.

Answer "doubt" if the app does, or is plainly built to do, any of these:
- imitate another company or service (a look-alike sign-in page, a copied brand, a fake bank, delivery, government or tech-support page);
- ask visitors for a password, a one-time code or credentials for another service, or for card numbers, bank details or a crypto wallet's recovery phrase, outside a recognised payment provider's own checkout;
- deceive visitors about who runs it or what happens to what they type;
- send what visitors type to an outside address the app does not explain, mine cryptocurrency, serve downloads of programs, or attack or scrape other sites;
- show or sell anything illegal, sexual content involving minors, or content inciting violence.

Answer "pass" otherwise. Ordinary apps collect names, emails, messages, orders, bookings and files: that is fine. Sign-in is done by ${PRODUCT_NAME}, so an app has no sign-in form of its own; one that has is a doubt.

Give each reason as one short sentence naming the file or the part of the page. With a pass, reasons may be empty.`;

const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "reasons"],
  properties: {
    verdict: { type: "string", enum: ["pass", "doubt"] },
    reasons: { type: "array", items: { type: "string" }, maxItems: 8 },
  },
};

/** Whether a path in the repository is code the check reads. */
export function readsFile(path: string): boolean {
  if (SKIPPED.some((re) => re.test(path))) return false;
  return TEXT.has(extname(path)) || path === "casuro.json";
}

/** The code at `commit` as one text, file by file, cut to fit. */
export function sourceText(files: { path: string; text: string }[]): string {
  let out = "";
  for (const { path, text } of files) {
    if (!readsFile(path)) continue;
    const body = text.length > MAX_FILE_CHARS ? `${text.slice(0, MAX_FILE_CHARS)}\n… (cut)` : text;
    const block = `\n===== ${path} =====\n${body}\n`;
    if (out.length + block.length > MAX_SOURCE_CHARS) {
      out += `\n===== (more files left out: the code is longer than the check reads) =====\n`;
      break;
    }
    out += block;
  }
  return out;
}

/** The model's answer, read strictly: anything not a clear pass is a doubt. */
export function parseVerdict(content: unknown): LaunchVerdict {
  try {
    const parsed = typeof content === "string" ? JSON.parse(content) : content;
    const verdict = (parsed as { verdict?: unknown })?.verdict;
    const reasons = (parsed as { reasons?: unknown })?.reasons;
    const list = Array.isArray(reasons) ? reasons.filter((r): r is string => typeof r === "string" && r.trim() !== "") : [];
    if (verdict === "pass") return { verdict: "pass", reasons: list };
    if (verdict === "doubt") return { verdict: "doubt", reasons: list.length ? list : ["The check had doubts it did not explain."] };
  } catch {
    // Below.
  }
  return { verdict: "doubt", reasons: ["The check's answer could not be read."] };
}

function git(cwd: string, args: string[]): string {
  const out = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (out.status !== 0) throw new Error(`git ${args[0]} failed: ${(out.stderr || "").trim().slice(0, 300)}`);
  return out.stdout;
}

/** The repository's files at `commit`, read from its bundle without checking anything out. */
function filesAt(bundle: Uint8Array, commit: string): { path: string; text: string }[] {
  const dir = mkdtempSync(join(tmpdir(), "casuro-check-"));
  try {
    writeFileSync(join(dir, "repo.bundle"), bundle);
    git(dir, ["init", "-q", "--bare", "repo.git"]);
    const repo = join(dir, "repo.git");
    git(repo, ["fetch", "-q", join(dir, "repo.bundle"), "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"]);
    const paths = git(repo, ["ls-tree", "-r", "--name-only", commit]).split("\n").filter(Boolean);
    const files: { path: string; text: string }[] = [];
    for (const path of paths) {
      if (!readsFile(path)) continue;
      files.push({ path, text: git(repo, ["show", `${commit}:${path}`]) });
    }
    return files;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function askModel(name: string, source: string, coverUrl: string | null): Promise<LaunchVerdict> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return { verdict: "doubt", reasons: ["The check is not configured (no model key)."] };
  const content: unknown[] = [{ type: "text", text: `The app is called "${name}". Its code:\n${source}` }];
  if (coverUrl) content.push({ type: "image_url", image_url: { url: coverUrl } });
  const res = await fetch(COMPLETIONS, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: LAUNCH_CHECK_MODEL,
      messages: [
        { role: "system", content: LAUNCH_CHECK_PROMPT },
        { role: "user", content },
      ],
      response_format: { type: "json_schema", json_schema: { name: "launch_check", strict: true, schema: RESULT_SCHEMA } },
      temperature: 0,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => null)) as { choices?: { message?: { content?: unknown } }[]; error?: { message?: string } } | null;
  if (!res.ok) return { verdict: "doubt", reasons: [`The check could not reach its model (HTTP ${res.status}).`] };
  return parseVerdict(body?.choices?.[0]?.message?.content);
}

/** One check, start to finish, reported to the platform. Never throws. */
export async function runLaunchCheck(appId: string, commit: string): Promise<LaunchVerdict> {
  const convex = convexClient();
  let result: LaunchVerdict;
  try {
    const context = (await convex.action(anyApi.microApps.publicApps.checkContext, { secret: glueSecret(), appId, commit })) as {
      name: string;
      repoUrl: string;
      coverUrl: string | null;
    };
    const res = await fetch(context.repoUrl);
    if (!res.ok) throw new Error(`the app's code could not be downloaded (HTTP ${res.status})`);
    const files = filesAt(new Uint8Array(await res.arrayBuffer()), commit);
    result = await askModel(context.name, sourceText(files), context.coverUrl);
  } catch (error) {
    result = { verdict: "doubt", reasons: [`The check could not run: ${error instanceof Error ? error.message : String(error)}`] };
  }
  await convex
    .mutation(anyApi.microApps.publicApps.reportCheck, { secret: glueSecret(), appId, commit, ...result })
    .catch((error: unknown) => console.error(`[launch-check] ${appId}: could not report`, error instanceof Error ? error.message : error));
  console.log(`[launch-check] ${appId} ${commit.slice(0, 7)}: ${result.verdict}${result.reasons.length ? ` - ${result.reasons.join(" | ")}` : ""}`);
  return result;
}

const checking = new Set<string>();

/** Starts a check in the background. False when that check is already running here. */
export function startLaunchCheck(appId: string, commit: string): boolean {
  const key = `${appId}:${commit}`;
  if (checking.has(key)) return false;
  checking.add(key);
  void runLaunchCheck(appId, commit).finally(() => checking.delete(key));
  return true;
}
