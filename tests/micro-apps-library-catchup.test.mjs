import { describe, expect, test } from "bun:test";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { APP_DIR, catchUpLibrary, takeLibraryNote } from "../apps/agents/flue/src/sandboxes/app-project.ts";
import {
  libraryCommitMessage,
  libraryNote,
  libraryReportCommand,
  mergeIndex,
  mergePackageJson,
  parseLibraryReport,
  planLibraryUpdate,
  readStarterLibrary,
} from "../apps/agents/flue/src/sandboxes/library-catchup.ts";
import { platformFilesCommand, platformFilesProblem } from "../apps/agents/flue/src/sandboxes/platform-files.ts";

// An older app brought up to the starter's library before its builder works.

const REPO = join(import.meta.dir, "..");
const STARTER_DIR = join(REPO, "apps/agents/flue/template-app");
const starter = readStarterLibrary(STARTER_DIR);
const sha = (text) => createHash("sha256").update(text).digest("hex");

describe("the starter's library", () => {
  test("holds the optional platform files and every check script its check runs, with what they import", () => {
    expect(Object.keys(starter.files).sort()).toEqual(
      [
        "scripts/check-build.mjs",
        "scripts/check-env.mjs",
        "scripts/check-gateway.mjs",
        "scripts/check-jobs.mjs",
        "scripts/check-webhooks.mjs",
        "src/casuro/job-header.ts",
        "src/casuro/jobs.ts",
      ].sort(),
    );
    expect(starter.scripts.sort()).toEqual([
      "scripts/check-build.mjs",
      "scripts/check-env.mjs",
      "scripts/check-gateway.mjs",
      "scripts/check-jobs.mjs",
      "scripts/check-webhooks.mjs",
    ]);
  });
});

describe("the report", () => {
  test("reads hashes, missing files, index.ts, package.json and uncommitted paths", () => {
    const output = [
      `${"a".repeat(64)}  src/casuro/jobs.ts`,
      "MISSING  src/casuro/job-header.ts",
      "@@casuro index",
      `B${Buffer.from('export { files } from "./files";\n').toString("base64")}`,
      "@@casuro package",
      "MISSING",
      "@@casuro dirty",
      " M src/app/page.tsx",
      "?? notes.md",
      "R  old.ts -> package.json",
    ].join("\n");
    expect(parseLibraryReport(output)).toEqual({
      hashes: { "src/casuro/jobs.ts": "a".repeat(64) },
      index: 'export { files } from "./files";\n',
      packageJson: null,
      dirty: ["src/app/page.tsx", "notes.md", "package.json"],
    });
  });

  test("an empty index.ts is empty, not missing", () => {
    expect(parseLibraryReport("@@casuro index\nB\n@@casuro package\nMISSING\n@@casuro dirty\n").index).toBe("");
  });

  test("an app up to date with the starter has nothing to write", () => {
    const app = {
      hashes: Object.fromEntries(Object.entries(starter.files).map(([p, d]) => [p, sha(d)])),
      index: starter.index,
      packageJson: readFileSync(join(STARTER_DIR, "package.json"), "utf8"),
      dirty: [],
    };
    expect(planLibraryUpdate(starter, app, sha).writes).toEqual([]);
  });

  test("a platform file at an older known version is kept; a changed one is replaced; a changed check script is replaced", () => {
    const app = {
      hashes: {
        ...Object.fromEntries(Object.entries(starter.files).map(([p, d]) => [p, sha(d)])),
        "src/casuro/jobs.ts": "f".repeat(64),
        "scripts/check-jobs.mjs": "e".repeat(64),
      },
      index: starter.index,
      packageJson: readFileSync(join(STARTER_DIR, "package.json"), "utf8"),
      dirty: [],
    };
    expect(planLibraryUpdate(starter, app, sha).files.sort()).toEqual(["scripts/check-jobs.mjs", "src/casuro/jobs.ts"]);
  });

  test("a path holding uncommitted work is left for later", () => {
    const app = { hashes: {}, index: starter.index, packageJson: null, dirty: ["src/casuro/jobs.ts"] };
    const update = planLibraryUpdate(starter, app, sha);
    expect(update.skipped).toEqual(["src/casuro/jobs.ts"]);
    expect(update.writes.map((w) => w.path)).not.toContain("src/casuro/jobs.ts");
  });
});

describe("index.ts", () => {
  const starterIndex = [
    "// The library.",
    'export { getVisitor } from "./visitor";',
    'export { files } from "./files";',
    'export { jobs, isJob, jobOf, type Job, type EnqueueOptions } from "./jobs";',
    'export type { Visitor } from "./signature";',
    "",
  ].join("\n");

  test("the starter's export lines the app lacks are added at the end, the app's own kept", () => {
    const app = ['export { getVisitor } from "./visitor";', 'export { files } from "./files";', 'export { slugify } from "./slug";', ""].join("\n");
    const merged = mergeIndex(app, starterIndex);
    expect(merged.text).toBe(
      app + 'export { jobs, isJob, jobOf, type Job, type EnqueueOptions } from "./jobs";\nexport type { Visitor } from "./signature";\n',
    );
    expect(merged.added).toEqual(["jobs", "isJob", "jobOf", "Job", "EnqueueOptions", "Visitor"]);
    expect(merged.modules).toEqual(["./jobs", "./signature"]);
  });

  test("names the app already exports, in a line of its own, are not added again", () => {
    const app = 'export { getVisitor } from "./visitor";\nexport { files } from "./files";\nexport { jobs } from "./jobs";\nexport type { Visitor } from "./signature";';
    const merged = mergeIndex(app, starterIndex);
    expect(merged.text).toBe(`${app}\nexport { isJob, jobOf, type Job, type EnqueueOptions } from "./jobs";\n`);
    expect(merged.added).toEqual(["isJob", "jobOf", "Job", "EnqueueOptions"]);
  });

  test("an up-to-date index is left as it is", () => {
    expect(mergeIndex(starterIndex, starterIndex)).toEqual({ text: starterIndex, added: [], modules: [] });
  });

  test("a missing index is the starter's", () => {
    expect(mergeIndex(null, starterIndex).text).toBe(starterIndex);
  });
});

describe("package.json", () => {
  const starterScripts = {
    typecheck: "tsc --noEmit",
    "check-env": "node scripts/check-env.mjs",
    "check-webhooks": "node scripts/check-webhooks.mjs",
    "check-jobs": "node scripts/check-jobs.mjs",
    check: "bun run typecheck && bun run lint && bun run check-env && bun run check-webhooks && bun run check-jobs && bun run build",
  };
  const pkg = (scripts) => `${JSON.stringify({ name: "lumen", scripts, dependencies: { next: "16.2.2" } }, null, 2)}\n`;

  test("the starter's check steps go where the starter has them, with their scripts", () => {
    const merged = mergePackageJson(
      pkg({
        dev: "next dev",
        "check-env": "node scripts/check-env.mjs",
        check: "bun run typecheck && bun run lint && bun run check-env && bun run build",
      }),
      starterScripts,
    );
    const out = JSON.parse(merged.text);
    expect(out.scripts.check).toBe(starterScripts.check);
    expect(Object.keys(out.scripts)).toEqual(["dev", "check-env", "check-webhooks", "check-jobs", "check"]);
    expect(out.dependencies).toEqual({ next: "16.2.2" });
    expect(merged.steps).toEqual(["check-webhooks", "check-jobs"]);
  });

  test("the build with no variables takes the place of an app's plain build, so it builds once", () => {
    const now = {
      ...starterScripts,
      "check-build": "node scripts/check-build.mjs",
      check: "bun run typecheck && bun run lint && bun run check-env && bun run check-webhooks && bun run check-jobs && bun run check-build",
    };
    const merged = mergePackageJson(
      pkg({ "check-env": "node scripts/check-env.mjs", check: "bun run typecheck && bun run lint && bun run check-env && bun run build" }),
      now,
    );
    const out = JSON.parse(merged.text);
    expect(out.scripts.check).toBe(now.check);
    expect(out.scripts.check).not.toContain("bun run build");
    expect(out.scripts["check-build"]).toBe("node scripts/check-build.mjs");
    expect(merged.steps).toContain("check-build");
  });

  test("an app that changed its own check keeps its steps, and gets only Mates'", () => {
    const merged = mergePackageJson(
      pkg({
        test: "node --test",
        "check-env": "node scripts/check-env.mjs",
        // No lint, a test step of its own, and its own order.
        check: "bun run typecheck && npm test && bun run check-env && bun run build",
      }),
      starterScripts,
    );
    expect(JSON.parse(merged.text).scripts.check).toBe(
      "bun run typecheck && npm test && bun run check-env && bun run check-webhooks && bun run check-jobs && bun run build",
    );
  });

  test("an app whose script of that name is its own keeps it", () => {
    const merged = mergePackageJson(pkg({ "check-jobs": "node tools/jobs.mjs", check: "bun run check-jobs && bun run build" }), starterScripts);
    const out = JSON.parse(merged.text).scripts;
    expect(out["check-jobs"]).toBe("node tools/jobs.mjs");
    expect(out.check).toBe("bun run check-env && bun run check-webhooks && bun run check-jobs && bun run build");
  });

  test("a check from before the starter used Bun is run by Bun, its own steps kept", () => {
    const old = { ...starterScripts, check: `${starterScripts.check.replaceAll("bun run ", "npm run ")} && npm test` };
    const merged = mergePackageJson(pkg(old), starterScripts);
    expect(JSON.parse(merged.text).scripts.check).toBe(`${starterScripts.check} && npm test`);
    expect(merged.steps).toEqual([]);
    expect(mergePackageJson(merged.text, starterScripts)).toBeNull();
  });

  test("nothing changes for an app that already runs them", () => {
    expect(mergePackageJson(pkg(starterScripts), starterScripts)).toBeNull();
  });

  test("an app with no check gets the starter's", () => {
    const merged = mergePackageJson(pkg({ dev: "next dev" }), starterScripts);
    expect(JSON.parse(merged.text).scripts.check).toBe(starterScripts.check);
  });

  test("a package.json that cannot be read is left alone", () => {
    expect(mergePackageJson("{ not json", starterScripts)).toBeNull();
    expect(mergePackageJson(null, starterScripts)).toBeNull();
  });
});

describe("the builder's note", () => {
  test("says in two lines what came, and not to write its own", () => {
    const note = libraryNote(
      { writes: [], files: ["src/casuro/jobs.ts"], exports: ["jobs", "isJob"], modules: ["./jobs"], steps: ["check-jobs"], skipped: [] },
      "abcdef1234",
    );
    expect(note).toBe(
      "This app was made from an older starter, so Mates' library was brought up to the current one before this turn (commit abcdef1): wrote src/casuro/jobs.ts; @/casuro now exports jobs, isJob; bun run check now runs check-jobs.\nUse it as AGENTS.md describes; never write your own version of a file in src/casuro/ or scripts/check-*.mjs.",
    );
    expect(note.split("\n")).toHaveLength(2);
  });
});

// A sandbox whose app is a real git checkout in a temporary folder: commands
// run there, and the project's paths map onto it.
function localSandbox(dir, id = "sbx-local") {
  const map = (path) => (path.startsWith(`${APP_DIR}/`) ? join(dir, path.slice(APP_DIR.length + 1)) : join(dir, "..", "home", path.replace(/^\//, "")));
  const commands = [];
  return {
    sandboxId: id,
    commands: {
      async run(command) {
        commands.push(command);
        try {
          return { exitCode: 0, stdout: execSync(command, { cwd: dir, encoding: "utf8", shell: "/bin/bash" }), stderr: "" };
        } catch (error) {
          throw { exitCode: error.status ?? 1, stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? "") };
        }
      },
    },
    files: {
      async write(pathOrList, data) {
        const list = Array.isArray(pathOrList) ? pathOrList : [{ path: pathOrList, data }];
        for (const f of list) {
          mkdirSync(dirname(map(f.path)), { recursive: true });
          writeFileSync(map(f.path), f.data);
        }
      },
      async read(path) {
        if (!existsSync(map(path))) throw new Error("not found");
        return readFileSync(map(path), "utf8");
      },
      async remove(path) {
        rmSync(map(path), { force: true });
      },
    },
    commands_run: commands,
  };
}

