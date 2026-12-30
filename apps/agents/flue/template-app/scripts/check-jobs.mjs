// Fails when casuro.json "jobs" is not what Mates accepts, or when a
// declared job has no route that answers POST and checks the caller is
// Mates' clock (isJob or jobOf from @/casuro). Without the check, anyone
// who could reach the route could run the job. AGENTS.md, "Jobs".
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

// The platform's rules (apps/web/convex/microApps/jobs.ts).
export const MAX_JOBS = 10;
const MAX_PATH = 120;
const JOB_PATH = /^\/api(\/[A-Za-z0-9_.-]+)+$/;
const EVERY = /^(\d{1,4})(m|h)$/;
const ROUTE_FILE = /^route\.(?:[cm]?[jt]sx?)$/;

/** Minutes from "5m" or "1h", or null outside 5 minutes to 24 hours. */
export function everyMinutes(text) {
  const match = EVERY.exec(String(text));
  if (!match) return null;
  const minutes = Number(match[1]) * (match[2] === "h" ? 60 : 1);
  return minutes >= 5 && minutes <= 24 * 60 ? minutes : null;
}

// casuro.json "jobs": [{ path, every? }]. Absent is none.
export function readJobs(text) {
  const errors = [];
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    return { jobs: [], errors: [] }; // check-env reports a broken casuro.json
  }
  if (!manifest || typeof manifest !== "object" || manifest.jobs === undefined) return { jobs: [], errors };
  if (!Array.isArray(manifest.jobs)) return { jobs: [], errors: ['casuro.json "jobs" must be a list of { path, every }'] };
  if (manifest.jobs.length > MAX_JOBS) errors.push(`casuro.json declares ${manifest.jobs.length} jobs; at most ${MAX_JOBS}`);
  const jobs = [];
  const seen = new Set();
  for (const job of manifest.jobs) {
    const path = job?.path;
    if (typeof path !== "string" || path.length > MAX_PATH || !JOB_PATH.test(path) || path.split("/").some((s) => s === "." || s === "..")) {
      errors.push(`casuro.json job ${JSON.stringify(path)}: a path starts with /api/, has only letters, digits, - _ . and /, and is at most ${MAX_PATH} characters`);
      continue;
    }
    if (seen.has(path)) {
      errors.push(`casuro.json job ${path} is declared twice`);
      continue;
    }
    // A job route is Mates' clock's alone; a webhook route is open to
    // outside services. One path cannot be both.
    const hooks = Array.isArray(manifest.webhooks) ? manifest.webhooks.filter((w) => typeof w === "string") : [];
    if (hooks.some((w) => w.toLowerCase() === path.toLowerCase())) {
      errors.push(`casuro.json ${path} is declared as both a job and a webhook; give each its own route`);
      continue;
    }
    seen.add(path);
    if (job.every !== undefined && everyMinutes(job.every) === null) {
      errors.push(`casuro.json job ${path}: "every" is minutes or hours, from "5m" to "24h"`);
      continue;
    }
    jobs.push({ path, every: job.every });
  }
  return { jobs, errors };
}

function routeFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...routeFiles(path));
    else if (ROUTE_FILE.test(entry)) out.push(path);
  }
  return out;
}

// A route file's URL segments, as the App Router reads its folders: route
// groups "(name)" and slots "@name" add none, %5F is an underscore, a
// private folder "_name" is no route at all.
function routeSegments(appDir, file) {
  const folders = relative(appDir, file).split(sep).slice(0, -1);
  const out = [];
  for (const raw of folders) {
    if (/^\(.*\)$/.test(raw) || raw.startsWith("@")) continue;
    if (raw.startsWith("_")) return null;
    out.push(raw.replace(/%5F/gi, "_"));
  }
  return out;
}

// Whether a route's segments serve the path: equal, or a [param] for one
// segment, or a [...rest] / [[...rest]] for the rest.
function serves(segments, path) {
  const parts = path.split("/").filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (/^\[\[?\.\.\./.test(s)) return /^\[\[/.test(s) || parts.length > i;
    if (i >= parts.length) return false;
    if (/^\[.+\]$/.test(s)) continue;
    if (s !== parts[i]) return false;
  }
  return segments.length === parts.length;
}

const EXPORTS_POST = /export\s+(?:async\s+)?function\s+POST\b|export\s+(?:const|let|var)\s+POST\b|export\s*\{[^}]*\bPOST\b[^}]*\}/;
const CHECKS_CLOCK = /\b(?:isJob|jobOf)\s*\(/;

export function checkJobs(root) {
  const manifestPath = join(root, "casuro.json");
  if (!existsSync(manifestPath)) return [];
  const { jobs, errors } = readJobs(readFileSync(manifestPath, "utf8"));
  const appDir = join(root, "src", "app");
  const routes = routeFiles(appDir)
    .map((file) => ({ file, segments: routeSegments(appDir, file) }))
    .filter((r) => r.segments !== null);
  for (const job of jobs) {
    // An exact route wins over a dynamic one, as in the App Router.
    const exact = routes.find((r) => r.segments.join("/") === job.path.split("/").filter(Boolean).join("/"));
    const route = exact ?? routes.find((r) => serves(r.segments, job.path));
    if (!route) {
      errors.push(`job ${job.path} has no route: add src/app${job.path}/route.ts exporting POST`);
      continue;
    }
    const where = relative(root, route.file);
    const source = readFileSync(route.file, "utf8");
    if (!EXPORTS_POST.test(source)) errors.push(`${where} (job ${job.path}) does not export POST; Mates calls a job with POST`);
    if (!CHECKS_CLOCK.test(source)) {
      errors.push(`${where} (job ${job.path}) never checks its caller: start POST with "if (!isJob(request)) return new Response(null, { status: 403 })" (from @/casuro)`);
    }
  }
  return errors;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const errors = checkJobs(process.cwd());
  if (errors.length) {
    console.log(`check-jobs: ${errors.length} problem${errors.length === 1 ? "" : "s"}`);
    for (const e of errors) console.log(`  ${e}`);
    process.exit(1);
  }
  console.log("check-jobs: every declared job has a POST route that checks it is Mates' clock");
}
