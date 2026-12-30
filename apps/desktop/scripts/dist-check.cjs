// A step of `bun run dist` and the last one of `bun run dist:unsigned`: looks inside the packaged app and refuses it if it carries
// something it should not, or if it is not closed up: all of it in one sealed archive (asar) and every fuse below set. Nothing starts the
// app's own program as plain Node, so RunAsNode is off. Loose beside the archive is only what another program reads, by LOOSE. `node
// scripts/dist-check.cjs` checks the last build again.

const asar = require("@electron/asar");
const { FuseV1Options: Fuse, getCurrentFuseWire } = require("@electron/fuses");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { isBuiltin } = require("node:module");
const os = require("node:os");
const path = require("node:path");

const pkg = require("../package.json");
const RELEASE = path.join(__dirname, "../release");
const APP = path.join(RELEASE, "mac-arm64", `${pkg.build.productName}.app`);
const RESOURCES = path.join(APP, "Contents/Resources");
/** The pictures that go to Codex to show it the style (electron/avatars.cjs). */
const LOOSE = /^dist\/faces\/red-panda(-\w+)?\.(png|webp)$/;

async function check() {
  const problems = [];
  const archive = path.join(RESOURCES, "app.asar"), loose = `${archive}.unpacked`;
  if (!fs.existsSync(archive) || fs.existsSync(path.join(RESOURCES, "app"))) throw new Error("The app is not in one archive: asar must be on.");
  const INSIDE = fs.mkdtempSync(path.join(os.tmpdir(), "mates-check-"));
  asar.extractAll(archive, INSIDE);
  const under = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => !f.isDirectory()).map((f) => path.join(f.parentPath, f.name));

  const files = under(INSIDE), outside = fs.existsSync(loose) ? under(loose).map((f) => path.relative(loose, f)) : [];
  for (const name of outside) if (!LOOSE.test(name)) problems.push(`${name} lies loose beside the archive, where nothing seals it`);
  for (const name of files.map((f) => path.relative(INSIDE, f))) if (LOOSE.test(name) && !outside.includes(name)) problems.push(`${name} is in the archive, where Codex cannot read it`);
  for (const file of files) {
    const name = path.relative(INSIDE, file);
    if (!/^(electron|dist)\/|^(package\.json|THIRD_PARTY_NOTICES\.md)$/.test(name)) problems.push(`${name} does not belong in the app`);
    if (/\.map$|\.(pem|p8|p12|key)$|(^|\/)\.[^/]+$/.test(name)) problems.push(`${name} must not be shipped`);
    const text = fs.readFileSync(file, "latin1");
    if (text.includes(os.homedir())) problems.push(`${name} names a folder on this computer`);
    if (/\.[cm]?js$/.test(name) && /\/[/*]# sourceMappingURL=/.test(text)) problems.push(`${name} points at a source map`);
    if (/ELECTRON_RUN_AS_NODE/.test(text)) problems.push(`${name} starts the app as plain Node, which RunAsNode forbids`);
    // No node_modules in the app: the main process may only use Node, Electron and its own files. (ObjC.import, in a script for osascript, loads a part of macOS.)
    if (name.startsWith("electron/")) {
      for (const [, wanted] of text.matchAll(/(?<!\bObjC\.)\b(?:require|import)\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
        if (wanted === "electron" || isBuiltin(wanted)) continue;
        if (!wanted.startsWith(".")) { problems.push(`${name} needs the package ${wanted}, which is not in the app`); continue; }
        const target = path.resolve(path.dirname(file), wanted);
        if (!["", ".cjs", ".js", ".json"].some((ext) => fs.existsSync(target + ext))) problems.push(`${name} needs ${wanted}, which is not in the app`);
      }
    }
  }
  for (const name of ["electron/main.cjs", "electron/preload.cjs", "dist/index.html"]) if (!fs.existsSync(path.join(INSIDE, name))) problems.push(`${name} is missing`);

  const fuses = await getCurrentFuseWire(APP);
  const fuse = (name, on) => { if ((String.fromCharCode(fuses[Fuse[name]]) === "1") !== on) problems.push(`the fuse ${name} must be ${on ? "on" : "off"}`); };
  for (const name of ["RunAsNode", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments"]) fuse(name, false);
  for (const name of ["EnableCookieEncryption", "OnlyLoadAppFromAsar", "EnableEmbeddedAsarIntegrityValidation"]) fuse(name, true);

  if (spawnSync("codesign", ["--verify", "--deep", "--strict", APP]).status !== 0) problems.push("the app's seal is broken: macOS will not open it");

  fs.rmSync(INSIDE, { recursive: true, force: true });
  if (problems.length) {
    console.error(`\nDo not use this build:\n${problems.map((p) => `  - ${p}`).join("\n")}\n`);
    process.exit(1);
  }
  const unsigned = spawnSync("codesign", ["-dv", APP], { encoding: "utf8" }).stderr.includes("Signature=adhoc");
  const dmgs = fs.readdirSync(RELEASE).filter((f) => f.endsWith(".dmg"));
  console.log(`\nChecked: ${files.length} files inside, closed up (RunAsNode off, asar sealed).${unsigned ? `\nUNSIGNED, for this Mac only: macOS on another computer will refuse to open it. Do not publish it.\n${dmgs.map((f) => `  release/${f}`).join("\n")}\n  ${path.relative(path.dirname(RELEASE), APP)}` : ""}\n`);
}

check().catch((e) => { console.error(e); process.exit(1); });
