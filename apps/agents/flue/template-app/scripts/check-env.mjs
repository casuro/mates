// Fails when the app's code reads an environment variable that Mates does
// not set: neither one of the platform's variables nor an owner secret
// declared in casuro.json. A variable no one sets is a bug that shows only
// after release, and a secret the owner was never asked for cannot be set.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

// The platform's variables.
// NODE_ENV and NEXT_RUNTIME are set by Node and
// Next.js themselves, CASURO_TYPES_CHECKED by the build; they carry nothing
// secret.
export const PLATFORM_VARIABLES = [
  "DATABASE_URL",
  "CASURO_APP_ID",
  "CASURO_APP_TOKEN",
  "CASURO_PLATFORM_URL",
  "CASURO_GATEWAY_SECRET",
  "CASURO_SPACE",
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_PREFIX",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_SESSION_TOKEN",
  "CASURO_DEV_VISITOR",
  "CASURO_APP_ORIGIN",
  "CASURO_KEY_PROXY",
];
export const RUNTIME_VARIABLES = ["NODE_ENV", "NEXT_RUNTIME", "CASURO_TYPES_CHECKED"];

const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;

// Every read of process.env in one file: { names: [{ name, line }], problems: [{ line, message }] }.
// A read by a computed name, or of process.env as a whole, cannot be checked
// and is reported as a problem.
export function findEnvReads(source) {
  const names = [];
  const problems = [];
  const lineAt = (index) => source.slice(0, index).split("\n").length;
  const re = /process\.env\b/g;
  let m;
  while ((m = re.exec(source))) {
    const after = source.slice(m.index + m[0].length);
    const line = lineAt(m.index);
    const dot = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/.exec(after);
    const bracket = /^\s*(?:\?\.)?\[\s*(['"`])([^'"`]*)\1\s*\]/.exec(after);
    if (dot) {
      names.push({ name: dot[1], line });
      continue;
    }
    if (bracket) {
      names.push({ name: bracket[2], line });
      continue;
    }
    const before = source.slice(0, m.index);
    const destructure = /\{([^{}]*)\}\s*=\s*$/.exec(before);
    if (destructure) {
      for (const part of destructure[1].split(",")) {
        const name = part.trim().split(/[:=\s]/)[0];
        if (!name) continue;
        if (name.startsWith("...")) problems.push({ line, message: "copies all of process.env (...rest)" });
        else names.push({ name, line });
      }
      continue;
    }
    problems.push({ line, message: "reads process.env as a whole or by a computed name; read each variable by name" });
  }
  return { names, problems };
}

// casuro.json: { name: string, secrets: [{ name, description }] }.
export function readManifest(text) {
  const errors = [];
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    return { secrets: [], errors: ["casuro.json is not valid JSON"] };
  }
  if (!manifest || typeof manifest !== "object") return { secrets: [], errors: ["casuro.json must be an object"] };
  if (typeof manifest.name !== "string" || !manifest.name.trim()) errors.push('casuro.json needs a "name"');
  const secrets = [];
  if (!Array.isArray(manifest.secrets)) {
    errors.push('casuro.json needs "secrets": [] (a list of { name, description })');
  } else {
    for (const s of manifest.secrets) {
      if (!s || typeof s.name !== "string" || !SECRET_NAME.test(s.name)) {
        errors.push(`casuro.json secret ${JSON.stringify(s?.name)}: names are A-Z, 0-9 and _, starting with a letter`);
      } else if (PLATFORM_VARIABLES.includes(s.name) || RUNTIME_VARIABLES.includes(s.name)) {
        errors.push(`casuro.json secret ${s.name}: that name is set by Mates; pick another`);
      } else if (typeof s.description !== "string" || !s.description.trim()) {
        errors.push(`casuro.json secret ${s.name}: add a description the owner will read when setting it`);
      } else {
        secrets.push(s.name);
      }
    }
  }
  return { secrets, errors };
}

function listSources(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...listSources(path));
    else if (SOURCE.test(entry)) out.push(path);
  }
  return out;
}

export function checkProject(root) {
  const errors = [];
  const manifestPath = join(root, "casuro.json");
  const manifest = existsSync(manifestPath)
    ? readManifest(readFileSync(manifestPath, "utf8"))
    : { secrets: [], errors: ["casuro.json is missing"] };
  errors.push(...manifest.errors);
  const allowed = new Set([...PLATFORM_VARIABLES, ...RUNTIME_VARIABLES, ...manifest.secrets]);

  const files = [
    ...listSources(join(root, "src")),
    ...readdirSync(root)
      .filter((f) => /^next\.config\./.test(f))
      .map((f) => join(root, f)),
  ];
  for (const file of files) {
    const where = relative(root, file);
    const { names, problems } = findEnvReads(readFileSync(file, "utf8"));
    for (const p of problems) errors.push(`${where}:${p.line} ${p.message}`);
    for (const n of names) {
      if (!allowed.has(n.name)) {
        errors.push(
          `${where}:${n.line} reads ${n.name}, which Mates does not set. If the owner must provide it, declare it in casuro.json "secrets".`,
        );
      }
    }
  }
  return errors;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const errors = checkProject(process.cwd());
  if (errors.length) {
    console.log(`check-env: ${errors.length} problem${errors.length === 1 ? "" : "s"}`);
    for (const e of errors) console.log(`  ${e}`);
    process.exit(1);
  }
  console.log("check-env: every environment variable the app reads is one Mates sets");
}
