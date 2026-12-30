import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The daemon in a mate's computer drives the browser its owner is signed in
// with (sandboxes/browser.ts, DAEMON_PY). The pages that browser opens can
// reach localhost as well, so a command is taken from the host only. The
// real daemon runs here with a stand-in for Playwright.

const { DAEMON_PY } = await import("../apps/agents/flue/src/sandboxes/browser.ts");
const { ENGINE_PY } = await import("../apps/agents/flue/src/sandboxes/browser-engine.ts");

const N = 10;
const dir = mkdtempSync(join(tmpdir(), "mate-daemon-"));
const tokenFile = join(dir, `daemon-${N}.token`);
let port;
let child;

/** One request, with exactly these headers. */
function send({ method = "POST", path = "/act", headers = {}, body = JSON.stringify({ op: "tabs" }) }) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", reject);
    req.end(method === "POST" ? body : undefined);
  });
}

beforeAll(async () => {
  port = await new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
  mkdirSync(join(dir, "playwright"));
  writeFileSync(join(dir, "playwright", "__init__.py"), "");
  writeFileSync(join(dir, "playwright", "sync_api.py"), "sync_playwright = None\n");
  // Whatever this edition's browser is launched with is stood in for as well.
  for (const [, module, names] of ENGINE_PY.matchAll(/^from (\S+) import (.+)$/gm)) {
    const file = join(dir, ...module.split("."));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(join(dirname(file), "__init__.py"), "");
    writeFileSync(`${file}.py`, names.split(",").map((name) => `${name.trim()} = None\n`).join(""));
  }
  writeFileSync(join(dir, "snapshot.js"), "");
  writeFileSync(join(dir, "browser.py"), DAEMON_PY);
  child = spawn("python3", [join(dir, "browser.py"), String(N), String(port), join(dir, "cookies.json"), join(dir, "identity.json")], { stdio: "inherit" });
  for (let i = 0; i < 100; i++) {
    if (await send({ method: "GET", path: "/health" }).then((r) => r.status === 200, () => false)) return;
    await Bun.sleep(50);
  }
  throw new Error("the daemon did not start");
});
afterAll(() => {
  child?.kill();
  rmSync(dir, { recursive: true, force: true });
});

const JSON_TYPE = { "Content-Type": "application/json" };
// Past every check, the daemon says the browser was never launched.
const TAKEN = /has not been launched/;

test("a page in the mate's browser cannot give the daemon a command", async () => {
  // What a page may send across sites with no preflight.
  const page = await send({ headers: { "Content-Type": "text/plain", Origin: "https://evil.test" } });
  expect(page.status).toBe(403);
  expect(page.text).not.toMatch(TAKEN);
  const token = existsSync(tokenFile) ? readFileSync(tokenFile, "utf8") : "";
  const withToken = { ...JSON_TYPE, "X-Mate-Token": token };
  for (const [headers, status] of [
    [{}, 415],
    [JSON_TYPE, 403],
    [{ ...JSON_TYPE, "X-Mate-Token": "guess" }, 403],
    [{ "X-Mate-Token": token, "Content-Type": "text/plain" }, 415],
    [{ ...withToken, Origin: "https://evil.test" }, 403],
    [{ ...withToken, Origin: "null" }, 403],
    // A site whose name was pointed at this machine.
    [{ ...withToken, Host: `evil.test:${port}` }, 403],
  ]) {
    const answer = await send({ headers });
    expect(answer.status).toBe(status);
    expect(answer.text).not.toMatch(TAKEN);
  }
  expect((await send({ method: "GET", path: "/health", headers: { Host: `evil.test:${port}` } })).status).toBe(404);
});

test("the host's own command is taken, with the token only this user can read", async () => {
  expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
  const curl = spawnSync(
    "bash",
    ["-c", `printf '%s' '{"op":"tabs"}' | curl -s -X POST -H 'Content-Type: application/json' -H "X-Mate-Token: $(cat ${tokenFile})" --data-binary @- localhost:${port}/act`],
    { encoding: "utf8" },
  );
  expect(curl.stdout).toMatch(TAKEN);
});

test("the screen's password does not come from Math.random", async () => {
  const { ensureMateView } = await import("../apps/agents/flue/src/sandboxes/browser.ts");
  const passwords = [];
  const sandbox = (sandboxId) => ({
    sandboxId,
    expose: async () => ({ origin: "https://desk.test" }),
    files: { makeDir: async () => true, write: async () => undefined },
    commands: {
      run: async (cmd) => {
        const m = /view\.sh \S+ (\S+) /.exec(cmd);
        if (m) passwords.push(m[1]);
        return { exitCode: 0, stdout: m ? `10 ${m[1]}\n` : "", stderr: "" };
      },
    },
  });
  const { random } = Math;
  Math.random = () => 0.5;
  try {
    for (const id of ["sbx-pw-1", "sbx-pw-2"]) await ensureMateView(sandbox(id), "mates:pw", "Nora");
  } finally {
    Math.random = random;
  }
  expect(passwords[0]).toMatch(/^[A-Za-z0-9]{16}$/);
  expect(passwords[1]).not.toBe(passwords[0]);
});
