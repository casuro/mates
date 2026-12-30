import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

// What a build of the Mac app is, and what it fetches. Nothing is built or signed.

const root = path.join(import.meta.dir, ".."), read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const pkg = JSON.parse(read("apps/desktop/package.json"));

test("a build is sealed, names nobody's certificate and no download, and is checked", () => {
  expect(pkg.build).toMatchObject({ forceCodeSigning: true, asar: true, electronFuses: { runAsNode: false, enableCookieEncryption: true, onlyLoadAppFromAsar: true, enableEmbeddedAsarIntegrityValidation: true }, mac: { hardenedRuntime: true, notarize: true } });
  expect(pkg.build.mac.identity).toBeUndefined();
  expect(pkg.downloads).toBeUndefined();
  for (const script of ["dist", "dist:unsigned"]) { expect(pkg.scripts[script]).toContain("--publish never"); expect(pkg.scripts[script]).toContain("dist-check.cjs"); }
});

test("each model file has an address that cannot change, a size and a hash, and its maker is named", () => {
  const files = JSON.parse(read("apps/desktop/electron/speech-files.json")), notices = read("apps/desktop/THIRD_PARTY_NOTICES.md");
  expect(files.reduce((n, f) => n + f.size, 0)).toBeLessThan(800e6);
  for (const f of files) {
    const [, repo] = /^https:\/\/huggingface\.co\/([\w.-]+\/[\w.-]+)\/resolve\/[0-9a-f]{40}\//.exec(f.url);
    expect(notices).toContain(repo);
    expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(f.to).toMatch(/^(turn|parakeet-unified-320ms|parakeet-ctc-110m)\/[\w./-]+$/);
    expect(f.to).not.toContain("..");
  }
});
