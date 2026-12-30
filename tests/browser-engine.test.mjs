import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// How the daemon in a mate's computer launches its browser
// (apps/agents/flue/src/sandboxes/browser-engine.ts), run in Python with a
// stand-in for Playwright.

const { DAEMON_PY, DEFAULT_HOME } = await import("../apps/agents/flue/src/sandboxes/browser.ts");
const python = spawnSync("python3", ["--version"]).status === 0;

function daemon(script) {
  const dir = mkdtempSync(join(tmpdir(), "mate-daemon-"));
  writeFileSync(join(dir, "browser.py"), DAEMON_PY);
  writeFileSync(join(dir, "snapshot.js"), "");
  mkdirSync(join(dir, "playwright"));
  writeFileSync(join(dir, "playwright", "__init__.py"), "");
  writeFileSync(join(dir, "playwright", "sync_api.py"), "def sync_playwright(): pass\n");
  writeFileSync(join(dir, "check.py"), `import json, sys\nsys.argv = ["browser.py", "10"]\nimport browser\n${script}`);
  const r = spawnSync("python3", ["check.py"], { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}

test.skipIf(!python)("the browser opens on the view's own profile, with the owner's timezone and language", () => {
  const [profile, opts, bare] = daemon(`
class Firefox:
    def launch_persistent_context(self, profile, **opts): return [profile, opts]
class PW: firefox = Firefox()
opts = browser.prepare_launch({"timezone": "Europe/Berlin", "languages": ["de-DE", "de"]})
print(json.dumps([*browser.open_browser(PW(), opts), browser.prepare_launch(None)]))
`);
  expect(profile).toBe("/home/user/.config/mate-browser-10");
  expect(opts).toMatchObject({ headless: false, timezone_id: "Europe/Berlin", locale: "de-DE" });
  expect(bare).toMatchObject({ timezone_id: DEFAULT_HOME.timezone, locale: DEFAULT_HOME.locale });
});
