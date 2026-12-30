import type { Machine } from "./providers";
import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "../glue";
import { APP_DIR, PREVIEW_PORT, appForAgent, type Person } from "./app-project";
import { PRODUCT_NAME } from "../instance";

// An app's cover: a picture of its first page, taken in the builder's
// sandbox with the headless Chromium the sandbox image carries
// (scripts/build-images.ts), and kept by Casuro for the app's card on
// the Apps page and in its Publish panel.
//
// It is always the latest saved version: taken when a turn that changed the
// app ends, and when the builder page wakes a preview whose cover is behind
// (forAgent's coverCommit against the sandbox's HEAD). Nothing waits on it
// and nothing fails because of it: a sandbox from an older image without a
// browser, a page that will not load, an upload that does not land are
// logged and tried again at the next of those moments.
//
// The page is the preview's own, on localhost inside the sandbox. Every
// request the page makes is signed as the gateway signs it (the starter's
// proxy.ts refuses anything else, down to a stylesheet), with the preview
// space's secret, which is already in the sandbox's .env.local.

/** Where the sandbox image keeps playwright-core and Chromium (images/recipe.ts). */
export const COVER_TOOLS_DIR = "/opt/casuro-cover";
export const COVER_BROWSERS_DIR = "/opt/casuro-cover/browsers";
const SCRIPT_PATH = "/home/user/.casuro/cover.mjs";
const SHOT_PATH = "/home/user/.casuro/cover.jpg";
// A link preview's shape and size (1200 x 630), which is also what the
// cards are cut to. The page is laid out 800 wide and drawn at one and a
// half times that: at 1200 wide most apps are a narrow column in a field
// of white, which a small card cannot be read at.
export const COVER_WIDTH = 1200;
export const COVER_HEIGHT = 630;
const COVER_SCALE = 1.5;
/**
 * Raised whenever the way a cover is taken changes, so every app's cover
 * is retaken the next time its preview is up.
 */
export const COVER_RECIPE = 4;

/**
 * The opening of a script that opens the preview in the sandbox's browser
 * (the cover's below, and app-look.ts's): `node <script> <out> <visitor
 * json> ...`. It gives the script `chromium`, the preview's `origin`, and
 * `signed(method, pathname)`, the headers the gateway would have added.
 */
export const PREVIEW_BROWSER_PREAMBLE = `import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const [, , out, visitorJson, ...rest] = process.argv;
const { chromium } = createRequire("${COVER_TOOLS_DIR}/package.json")("playwright-core");

const env = {};
for (const line of readFileSync("${APP_DIR}/.env.local", "utf8").split("\\n")) {
  const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
  if (!match) continue;
  let value = match[2];
  if (value.startsWith('"') && value.endsWith('"')) value = JSON.parse(value);
  env[match[1]] = value;
}
const appId = env.CASURO_APP_ID;
const secret = env.CASURO_GATEWAY_SECRET;
if (!appId || !secret) throw new Error("the preview's values are not in .env.local");

// By name, not by number: next dev lets only its own host load its dev
// resources, and by its number the page's live-reload connection is
// refused, so the page never comes alive (nothing a client component
// draws after loading is in the picture).
const origin = "http://localhost:${PREVIEW_PORT}";
const visitor = Buffer.from(visitorJson, "utf8").toString("base64url");
// As apps/web/micro-apps/gateway signs: the app, the time, the method, the path, the visitor.
function signed(method, pathname) {
  const timestamp = String(Date.now());
  const signature = createHmac("sha256", secret)
    .update(appId + "." + timestamp + "." + method.toUpperCase() + "." + pathname + "." + visitor)
    .digest("hex");
  return { "x-casuro-visitor": visitor, "x-casuro-timestamp": timestamp, "x-casuro-signature": signature };
}
// Where a page ends up after the app's own redirects ("/" sending an admin
// on to "/admin"), followed here with a signature for each hop. The browser
// would follow one itself carrying the first request's signature, which is
// for another path, and the app would refuse it.
async function finalPath(pathname) {
  let path = pathname;
  for (let hop = 0; hop < 5; hop++) {
    const response = await fetch(origin + path, { redirect: "manual", headers: signed("GET", new URL(origin + path).pathname) });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) return path;
    const next = new URL(location, origin + path);
    if (next.origin !== origin) return path;
    path = next.pathname + next.search;
  }
  return path;
}
// Only the app's own requests are signed; anything it loads from elsewhere
// goes as it is.
async function signRequests(context) {
  await context.route(
    (url) => url.origin === origin,
    async (route) => {
      const request = route.request();
      const headers = { ...request.headers(), ...signed(request.method(), new URL(request.url()).pathname) };
      if (!request.isNavigationRequest()) return route.continue({ headers });
      // An app whose users sign in with Clerk (add_user_sign_in) sends a
      // page load through Clerk's servers and back to the app's public
      // address, which from here is the gateway asking for a sign-in this
      // browser does not have. Clerk does that only for what the browser
      // marks as a page load, and the browser does not let that mark be
      // changed, so the load is fetched here as a plain request and handed
      // to the page: no one is signed in with Clerk in this browser, and
      // the page is drawn as the ${PRODUCT_NAME} visitor sees it.
      const response = await route.fetch({ headers: { ...headers, "sec-fetch-dest": "empty", accept: "*/*" }, maxRedirects: 0 });
      return route.fulfill({ response });
    },
  );
}
`;

/**
 * The script that takes the picture, run with Node in the sandbox:
 * `node cover.mjs <out.jpg> <visitor json> [path]` (the app's first page
 * when no path is given). Kept as text here, outside
 * the app's project, so it is never committed with an app or changed by one.
 */
export const COVER_SCRIPT = `${PREVIEW_BROWSER_PREAMBLE}
const browser = await chromium.launch({ args: ["--no-sandbox"] });
try {
  const context = await browser.newContext({
    viewport: { width: ${COVER_WIDTH / COVER_SCALE}, height: ${COVER_HEIGHT / COVER_SCALE} },
    deviceScaleFactor: ${COVER_SCALE},
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  await signRequests(context);
  const page = await context.newPage();
  const response = await page.goto(origin + (await finalPath(rest[0] || "/")), { waitUntil: "networkidle", timeout: 45000 });
  const status = response ? response.status() : 0;
  if (status >= 400 || status === 0) throw new Error("the first page answered " + status);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  await page.screenshot({ path: out, type: "jpeg", quality: 88 });
  console.log("cover " + status);
} finally {
  await browser.close();
}
`;

/** Who the picture is taken as: the app's own person, as an admin, so it shows what its owner sees. */
export function coverVisitor(person: Person | null | undefined): string {
  return JSON.stringify({
    id: "casuro-cover",
    email: person?.email ?? "owner@example.com",
    name: person?.name ?? null,
    role: "admin",
  });
}

// One picture per session at a time; a second ask while one is being taken
// waits for it and then looks again, so the last saved version always wins.
const taking: Map<string, Promise<void>> = ((globalThis as { __casuroAppCovers?: Map<string, Promise<void>> })
  .__casuroAppCovers ??= new Map());

/**
 * Take the app's cover if the one Casuro holds is not of the sandbox's
 * current version. Never throws.
 */
export function refreshCover(sandbox: Machine, sessionId: string): Promise<void> {
  const before = taking.get(sessionId) ?? Promise.resolve();
  const next = before
    .then(() => takeCover(sandbox, sessionId))
    .catch((error: unknown) => {
      console.warn(`[apps] cover for ${sessionId} was not taken:`, error instanceof Error ? error.message : error);
    })
    .finally(() => {
      if (taking.get(sessionId) === next) taking.delete(sessionId);
    });
  taking.set(sessionId, next);
  return next;
}

async function takeCover(sandbox: Machine, sessionId: string): Promise<void> {
  const run = (command: string, timeoutMs = 30_000) =>
    sandbox.commands.run(command, { cwd: APP_DIR, timeoutMs }).catch((error: unknown) => {
      const e = error as { exitCode?: number; stdout?: string; stderr?: string; message?: string };
      return { exitCode: e.exitCode ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? e.message ?? String(error) };
    });

  // A sandbox from an image built before covers has no browser.
  if (!(await sandbox.files.exists(`${COVER_TOOLS_DIR}/node_modules/playwright-core/package.json`))) {
    throw new Error("this sandbox's image has no browser (rebuild the template with scripts/build-images.ts)");
  }
  const head = (await run("git rev-parse HEAD")).stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(head)) return; // Nothing saved yet.
  const view = (await appForAgent(sessionId)) as {
    headCommit?: string | null;
    coverCommit?: string | null;
    coverRecipe?: number | null;
    coverPath?: string | null;
    coverShows?: string | null;
    requester?: Person | null;
  };
  // The page the owner chose for the cover (set_cover); the first page otherwise.
  const path = view.coverPath && /^\/[A-Za-z0-9\-._~%/]*$/.test(view.coverPath) ? view.coverPath : null;
  // Before the builder's first saved version the sandbox serves the bare
  // starter, which is not a picture of the app.
  if (!view.headCommit) return;
  if (view.coverCommit === head && view.coverRecipe === COVER_RECIPE && (view.coverShows ?? null) === path) return;

  await sandbox.files.write(SCRIPT_PATH, COVER_SCRIPT);
  const shot = await run(
    `PLAYWRIGHT_BROWSERS_PATH=${COVER_BROWSERS_DIR} node ${SCRIPT_PATH} ${SHOT_PATH} '${coverVisitor(view.requester).replace(/'/g, "'\\''")}'${path ? ` '${path}'` : ""}`,
    90_000,
  );
  if (shot.exitCode !== 0) throw new Error((shot.stderr || shot.stdout).trim().split("\n").slice(-3).join(" | ").slice(0, 400));

  const bytes = await sandbox.files.read(SHOT_PATH, { format: "bytes" });
  const convex = convexClient();
  const uploadUrl = (await convex.mutation(anyApi.microApps.builder.coverUploadUrl, { secret: glueSecret(), sessionId })) as string;
  const sent = await fetch(uploadUrl, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: new Uint8Array(bytes) });
  if (!sent.ok) throw new Error(`upload failed with HTTP ${sent.status}`);
  const { storageId } = (await sent.json()) as { storageId: string };
  await convex.mutation(anyApi.microApps.builder.setCover, {
    secret: glueSecret(),
    sessionId,
    storageId,
    commit: head,
    recipe: COVER_RECIPE,
    ...(path ? { path } : {}),
  });
  console.log(`[apps] cover for ${sessionId} taken at ${head.slice(0, 7)} (${bytes.byteLength} bytes)`);
}
