import { CommandExitError, type Machine } from "./providers";
import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "../glue";
import { APP_DIR, isAppGone } from "./app-project";
import { COVER_BROWSERS_DIR, COVER_TOOLS_DIR, PREVIEW_BROWSER_PREAMBLE, coverVisitor } from "./app-cover";

// An app's first page, seen while the builder is still on its first
// version: the owner's window shows the preview from the moment the app's
// own first page works, not only once a version is saved.
//
// A script in the sandbox watches the app's first page during that first
// build and prints a line each time the answer changes; this file passes
// each on to Casuro (builder.ts setFirstPage), which the window follows.
// It is a sign about the preview alone. Whether the app has a saved version
// (headCommit) is another matter, and nothing here touches it.
//
// Works means all of: the page is no longer the starter's, it answers 200
// without an error in it, and in a real browser it draws something with no
// error over it. A page that breaks afterwards is taken back once it has
// stayed broken for a moment (files are written one at a time, so a page is
// often broken between two of them), and shown again when it is mended.

const SCRIPT_PATH = "/home/user/.casuro/first-page.mjs";
// The process of the run under way. Killing waits a moment for one that is only being started.
const RUN_FILE = "/home/user/.casuro/first-page.run";
const KILL_RUN = `for i in $(seq 20); do [ -s ${RUN_FILE} ] && break; sleep 0.25; done; kill $(cat ${RUN_FILE}) 2>/dev/null || true`;

/**
 * Words only the untouched starter's page has (template-app/src/app/page.tsx),
 * as they are in its HTML: a page half changed from it is not yet the app's own.
 */
export const STARTER_WORDS = ["An example table. Replace it with the app", "The database is not ready. Run bun run db:migrate."];
/** How long a page that was shown may be broken before it is taken back. */
const BROKEN_GRACE_MS = 2_500;
/** A first build is far shorter; a watch nobody stopped ends by itself. */
const LONGEST_WATCH_MS = 60 * 60 * 1000;

/** `node first-page.mjs <pid file> <visitor json>`: prints "first-page yes" or "first-page no" as it changes. */
export const FIRST_PAGE_SCRIPT = `${PREVIEW_BROWSER_PREAMBLE}
import { execFileSync } from "node:child_process";
import { readdirSync, statSync, writeFileSync } from "node:fs";

// One watch per sandbox: a new one takes over from one a restart left behind.
try {
  process.kill(Number(readFileSync(out, "utf8")));
} catch {}
writeFileSync(out, String(process.pid));

const PAGE = "src/app/page.tsx";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const read = (path) => {
  try {
    return readFileSync("${APP_DIR}/" + path, "utf8");
  } catch {
    return null;
  }
};
const git = (...args) => execFileSync("git", args, { cwd: "${APP_DIR}", encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
// The repository's first commit is the starter as it came.
let starter = null;
try {
  starter = git("show", git("rev-list", "--max-parents=0", "HEAD").trim().split("\\n")[0] + ":" + PAGE);
} catch {}
const untouched = () => starter !== null && read(PAGE) === starter;

// What the page is made from, as one text that changes when any of it does.
function stamp() {
  let newest = 0;
  let count = 0;
  const walk = (path) => {
    let info;
    try {
      info = statSync(path);
    } catch {
      return;
    }
    count++;
    newest = Math.max(newest, info.mtimeMs);
    if (info.isDirectory()) for (const name of readdirSync(path)) walk(path + "/" + name);
  };
  for (const name of ["src", "package.json", "next.config.ts", ".env.local"]) walk("${APP_DIR}/" + name);
  return count + "." + newest;
}

const STARTER_WORDS = ${JSON.stringify(STARTER_WORDS)};
async function within(ms, work) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, no) => (timer = setTimeout(() => no(new Error("too slow")), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** The page's server side: it answers as a page, not the starter's, with no error in it. */
async function answers() {
  const path = await finalPath("/");
  const response = await fetch(origin + path, {
    redirect: "manual",
    headers: { ...signed("GET", new URL(origin + path).pathname), accept: "text/html" },
  });
  const html = await response.text();
  if (response.status !== 200 || !(response.headers.get("content-type") || "").includes("text/html")) return false;
  if (STARTER_WORDS.some((words) => html.includes(words))) return false;
  // Next's marks for a page that failed after it had begun to answer. What
  // is only left to the browser to draw carries a mark too, and is no error.
  return !html.includes('id="__next_error__"') && !/<template data-dgst="(?!BAILOUT_TO_CLIENT|NEXT_)/.test(html);
}

/** The page in a browser: it draws something, with no error over it. */
async function draws() {
  // The page is handed to the browser (signRequests), which newer Chromiums
  // then take for one from the internet and keep off localhost: its
  // live-reload connection fails and nothing in it comes alive.
  const browser = await chromium.launch({
    args: ["--no-sandbox", "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets"],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await signRequests(context);
    const page = await context.newPage();
    await page.goto(origin + (await finalPath("/")), { waitUntil: "load", timeout: 30000 });
    await page.waitForTimeout(1000);
    return await page.evaluate(() => {
      const overlay = [...document.querySelectorAll("nextjs-portal")].some((el) =>
        el.shadowRoot?.querySelector("[data-nextjs-dialog], [data-nextjs-dialog-overlay]"),
      );
      if (overlay) return false;
      const text = document.body.innerText.replace(/\\s+/g, " ").trim();
      const pictures = [...document.querySelectorAll("img, svg, canvas, video")].some((el) => {
        const box = el.getBoundingClientRect();
        return box.width >= 200 && box.height >= 100;
      });
      return text.length >= 20 || pictures;
    });
  } finally {
    await browser.close();
  }
}

// Null until the first answer, which is always told: a watch that takes over
// from another does not know what that one last said.
let shown = null;
const tell = (now) => {
  if (now === shown) return;
  shown = now;
  console.log("first-page " + (now ? "yes" : "no"));
};

const ends = Date.now() + ${LONGEST_WATCH_MS};
let seen = "";
let changedAt = 0;
let drawn = "";
let next = 0;
let brokenSince = 0;
while (Date.now() < ends) {
  await sleep(700);
  if (untouched()) {
    tell(false);
    continue;
  }
  const now = stamp();
  if (now === seen && Date.now() < next) continue;
  if (now !== seen) changedAt = Date.now();
  seen = now;
  const asked = Date.now();
  const answered = await within(45000, answers()).catch(() => false);
  // The browser is heavy, so it looks before the page is shown and then once
  // after each change has settled, for what only breaks in a browser. The
  // rest of the time the page's answer says enough.
  const look = !shown || (drawn !== seen && Date.now() - changedAt >= 3000);
  const looked = answered && look ? await within(60000, draws()).catch(() => false) : answered;
  if (answered && look) drawn = looked ? seen : "";
  const works = answered && looked;
  if (works) {
    brokenSince = 0;
    tell(true);
    // The page can break without a file changing (its data), so it is looked at now and then.
    next = Date.now() + 5000;
  } else if (shown) {
    brokenSince ||= asked;
    if (answered || Date.now() - brokenSince >= ${BROKEN_GRACE_MS}) tell(false);
    next = 0;
  } else {
    tell(false);
    // Mended without a file changing (a migration), or slow to draw.
    next = Date.now() + (answered ? 10000 : 4000);
  }
  // The server notices a change a moment after the file has it, so an
  // answer this soon may still be about the page as it was.
  if (Date.now() - changedAt < 5000) next = Math.min(next, Date.now() + 1000);
}
process.exit(0);
`;

/** Reads the watch's lines out of its output, which arrives in pieces. */
export function firstPageLines(onChange: (works: boolean) => void): (piece: string) => void {
  let rest = "";
  return (piece) => {
    const lines = (rest + piece).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (line === "first-page yes") onChange(true);
      else if (line === "first-page no") onChange(false);
    }
  };
}

interface Watch {
  stopped: boolean;
  kill?: () => Promise<unknown>;
}
const watches: Map<string, Watch> = ((globalThis as { __casuroFirstPageWatches?: Map<string, Watch> }).__casuroFirstPageWatches ??=
  new Map());

const RETRY_MS = 3_000;
/** How often a watch that ended by accident (its sandbox replaced, the line to it lost) is begun again. */
const MAX_STARTS = 10;

/**
 * Watch an app's first page while its first version is built. `current` is
 * the session's sandbox as it is now, which may come later or be replaced.
 * Does nothing when this session is already watched. Never throws, and
 * nothing waits on it. `retryMs` can be given for tests.
 */
export function watchFirstPage(sessionId: string, current: () => Machine | undefined, retryMs = RETRY_MS): void {
  if (watches.has(sessionId)) return;
  const watch: Watch = { stopped: false };
  watches.set(sessionId, watch);
  void keepWatching(sessionId, watch, current, retryMs)
    .catch((error: unknown) => console.warn(`[apps] ${sessionId} first page is not watched:`, error instanceof Error ? error.message : error))
    .finally(() => {
      if (watches.get(sessionId) === watch) watches.delete(sessionId);
    });
}

/** The turn is over: what it made is saved, or left as last seen. */
export function stopFirstPageWatch(sessionId: string): void {
  const watch = watches.get(sessionId);
  if (!watch) return;
  watch.stopped = true;
  watches.delete(sessionId);
  void watch.kill?.().catch(() => undefined);
}

async function keepWatching(sessionId: string, watch: Watch, current: () => Machine | undefined, retryMs: number): Promise<void> {
  const pause = () => new Promise((done) => setTimeout(done, retryMs));
  const giveUp = Date.now() + LONGEST_WATCH_MS;
  for (let starts = 0; starts < MAX_STARTS && !watch.stopped && Date.now() < giveUp; ) {
    const sandbox = current();
    if (!sandbox) {
      await pause();
      continue;
    }
    starts++;
    try {
      // An older image has no browser, and without one nothing is sure
      // enough to show: the window waits for the first version, as before.
      if (!(await sandbox.files.exists(`${COVER_TOOLS_DIR}/node_modules/playwright-core/package.json`))) return;
      if (await watchOnce(sandbox, sessionId, watch)) return;
    } catch (error) {
      if (watch.stopped || isAppGone(error)) return;
    }
    if (!watch.stopped) await pause();
  }
}

/** One run of the script. True when it ended by itself: there is no more to watch. */
async function watchOnce(sandbox: Machine, sessionId: string, watch: Watch): Promise<boolean> {
  await sandbox.files.write(SCRIPT_PATH, FIRST_PAGE_SCRIPT);
  if (watch.stopped) return true;
  // One after another, so the last thing seen is the last thing told.
  let telling: Promise<unknown> = Promise.resolve();
  const heard = firstPageLines((works) => {
    telling = telling
      .then(() => (watch.stopped ? undefined : reportFirstPage(sessionId, sandbox.sandboxId, works)))
      .catch((error: unknown) => {
        console.warn(`[apps] ${sessionId} first page was not reported:`, error instanceof Error ? error.message : error);
        if (isAppGone(error)) stopFirstPageWatch(sessionId);
      });
  });
  // Emptied first, so what is killed is this run and not one from before.
  await sandbox.commands.run(`rm -f ${RUN_FILE}`);
  if (watch.stopped) return true;
  watch.kill = async () => void (await sandbox.commands.run(KILL_RUN));
  const ended = await sandbox.commands
    .run(
      `echo $$ > ${RUN_FILE}; PLAYWRIGHT_BROWSERS_PATH=${COVER_BROWSERS_DIR} exec node ${SCRIPT_PATH} /home/user/.casuro/first-page.pid '${coverVisitor(null)}'`,
      { cwd: APP_DIR, timeoutMs: 0, onStdout: heard },
    )
    .catch((error: unknown) => {
      if (error instanceof CommandExitError) return error;
      throw error;
    });
  await telling;
  return ended.exitCode === 0;
}

/** Tell Casuro whether the app's first page works, in this sandbox. */
async function reportFirstPage(sessionId: string, sandboxId: string, works: boolean): Promise<void> {
  await convexClient().mutation(anyApi.microApps.builder.setFirstPage, { secret: glueSecret(), sessionId, sandboxId, works });
  console.log(`[apps] ${sessionId} first page ${works ? "works: the preview is shown" : "broke: the preview is held back"}`);
}
