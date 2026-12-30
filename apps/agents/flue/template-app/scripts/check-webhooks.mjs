// Fails when a webhook route the app declares in casuro.json "webhooks" is
// not a route that checks its sender. Mates lets a POST to a declared path
// through with no sign-in and no visitor, so the route alone decides
// whether to trust it: it must exist, take POST, and read a secret the
// owner sets (one declared in "secrets" without a host, which is the one
// kind the app holds itself) to check the sender's signature.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { findEnvReads } from "./check-env.mjs";

// The same rule as Mates': one exact path under /api/, no `.` or `..`
// segment, no empty one, no trailing slash.
const WEBHOOK_PATH = /^\/api(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;
const MAX_WEBHOOK_PATH = 120;
const MAX_WEBHOOKS = 10;
const ROUTE_FILES = ["route.ts", "route.js", "route.tsx", "route.jsx", "route.mjs"];
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
// How far a route's own imports are followed looking for the secret.
const MAX_FILES_FOLLOWED = 40;

// casuro.json's "webhooks" and the secrets the app holds itself.
export function readWebhooks(text) {
  const errors = [];
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    return { webhooks: [], held: [], routed: [], errors: [] }; // check-env says so
  }
  if (!manifest || typeof manifest !== "object" || manifest.webhooks === undefined) {
    return { webhooks: [], held: [], routed: [], errors };
  }
  const webhooks = [];
  if (!Array.isArray(manifest.webhooks)) {
    errors.push('casuro.json "webhooks" must be a list of paths, like ["/api/webhooks/ashby"]');
  } else {
    for (const path of manifest.webhooks) {
      if (typeof path !== "string" || path.length > MAX_WEBHOOK_PATH || !WEBHOOK_PATH.test(path)) {
        errors.push(`casuro.json webhook ${JSON.stringify(path)}: one exact path under /api/, letters, digits, - _ and ., no query, no trailing slash, at most ${MAX_WEBHOOK_PATH} characters`);
      } else if (webhooks.includes(path)) {
        errors.push(`casuro.json webhook ${path} is listed twice`);
      } else {
        webhooks.push(path);
      }
    }
    if (webhooks.length > MAX_WEBHOOKS) errors.push(`casuro.json declares ${webhooks.length} webhooks; at most ${MAX_WEBHOOKS}`);
  }
  const secrets = Array.isArray(manifest.secrets) ? manifest.secrets.filter((s) => s && typeof s.name === "string") : [];
  return {
    webhooks,
    held: secrets.filter((s) => !s.host).map((s) => s.name),
    routed: secrets.filter((s) => s.host).map((s) => s.name),
    errors,
  };
}

// A folder's name as the URL segment it serves: Next.js reads %5F as `_`.
function segmentName(entry) {
  try {
    return decodeURIComponent(entry);
  } catch {
    return entry;
  }
}

function dirs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((e) => !e.startsWith(".") && e !== "node_modules" && statSync(join(dir, e)).isDirectory());
}

/** The route file under `appDir` that Next.js serves for these segments, or null. Static folders win over dynamic ones, as in Next.js. */
export function findRouteFile(appDir, segments) {
  if (segments.length === 0) {
    const file = ROUTE_FILES.map((f) => join(appDir, f)).find((f) => existsSync(f));
    if (file) return file;
  }
  const entries = dirs(appDir);
  // A private folder (_name) is never part of the URL; (group) folders are not either, but pass through.
  const usable = entries.filter((e) => !e.startsWith("_"));
  const [head, ...rest] = segments;
  if (head !== undefined) {
    for (const e of usable) if (segmentName(e) === head && !e.startsWith("[") && !e.startsWith("(")) {
      const found = findRouteFile(join(appDir, e), rest);
      if (found) return found;
    }
  }
  for (const e of usable) if (e.startsWith("(") && e.endsWith(")")) {
    const found = findRouteFile(join(appDir, e), segments);
    if (found) return found;
  }
  for (const e of usable) {
    // A catch-all takes every segment left: none or more for [[...x]], one or more for [...x].
    if (/^\[\[\.\.\.[^\]]+\]\]$/.test(e) || (/^\[\.\.\.[^\]]+\]$/.test(e) && segments.length > 0)) {
      const found = findRouteFile(join(appDir, e), []);
      if (found) return found;
    } else if (/^\[[^\].]+\]$/.test(e) && head !== undefined) {
      const found = findRouteFile(join(appDir, e), rest);
      if (found) return found;
    }
  }
  return null;
}

export function exportsPost(source) {
  return (
    /export\s+(async\s+)?function\s+POST\b/.test(source) ||
    /export\s+(const|let|var)\s+POST\b/.test(source) ||
    /export\s*\{[^}]*\bPOST\b[^}]*\}/.test(source)
  );
}

// The app's own modules a file imports: relative ones and @/ (src/).
function localImports(file, source, root) {
  const out = [];
  const re = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(source))) {
    const spec = m[1] ?? m[2] ?? m[3];
    let base = null;
    if (spec.startsWith("@/")) base = join(root, "src", spec.slice(2));
    else if (spec.startsWith("./") || spec.startsWith("../")) base = join(dirname(file), spec);
    if (!base) continue;
    const candidates = [base, ...SOURCE_EXTENSIONS.map((x) => base + x), ...SOURCE_EXTENSIONS.map((x) => join(base, "index" + x))];
    const hit = candidates.find((c) => existsSync(c) && statSync(c).isFile());
    if (hit) out.push(hit);
  }
  return out;
}

/** Every variable a route reads from process.env, in its own file and the app's modules it imports. */
export function envReadsFrom(file, root) {
  const seen = new Set();
  const names = new Set();
  const queue = [file];
  while (queue.length && seen.size < MAX_FILES_FOLLOWED) {
    const next = queue.shift();
    if (seen.has(next)) continue;
    seen.add(next);
    const source = readFileSync(next, "utf8");
    for (const n of findEnvReads(source).names) names.add(n.name);
    queue.push(...localImports(next, source, root));
  }
  return names;
}

export function checkWebhooks(root) {
  const manifestPath = join(root, "casuro.json");
  if (!existsSync(manifestPath)) return [];
  const { webhooks, held, routed, errors } = readWebhooks(readFileSync(manifestPath, "utf8"));
  const appDir = join(root, "src", "app");
  for (const path of webhooks) {
    const file = findRouteFile(appDir, path.split("/").filter(Boolean));
    if (!file) {
      errors.push(`webhook ${path}: no route serves it; add src/app${path}/route.ts exporting POST`);
      continue;
    }
    const where = relative(root, file);
    if (!exportsPost(readFileSync(file, "utf8"))) {
      errors.push(`webhook ${path}: ${where} does not export POST, and a webhook is let through only as a POST`);
      continue;
    }
    const reads = envReadsFrom(file, root);
    if (held.some((name) => reads.has(name))) continue;
    if (routed.some((name) => reads.has(name))) {
      errors.push(`webhook ${path}: ${where} reads only secrets declared with a host, which the app never holds; declare the sender's signing secret without a host (declare_webhook does) and check the signature with it`);
    } else {
      errors.push(`webhook ${path}: ${where} never reads a secret; anyone can call it, so check the sender's signature with a secret from casuro.json (declare_webhook declares one)`);
    }
  }
  return errors;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const errors = checkWebhooks(process.cwd());
  if (errors.length) {
    console.log(`check-webhooks: ${errors.length} problem${errors.length === 1 ? "" : "s"}`);
    for (const e of errors) console.log(`  ${e}`);
    process.exit(1);
  }
  console.log("check-webhooks: every declared webhook route checks its sender with a secret");
}
