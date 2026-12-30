import { expect, test } from "bun:test";

// The mate's computer under load (apps/agents/flue/src/sandboxes/browser.ts).
// Two rules. A toolkit check that did not answer in time is a busy
// computer, not a missing package: it must not lead to a pip install,
// which on a starved machine only times out too. And a mate view whose
// browser has not been used for VIEW_IDLE_MS gets its browser and daemon
// stopped, so idle mates stop eating the CPU of the one that is browsing;
// its next browser action brings them back through view.sh's browser
// stage, on the same display and stream.
//
// The sandbox is a small model: each command is answered by the first
// handler whose pattern it matches, and every command is recorded.

const { CommandExitError, CommandTimeoutError } = await import("../apps/agents/flue/src/sandboxes/providers/types.ts");
const browser = await import("../apps/agents/flue/src/sandboxes/browser.ts");
const { ENGINE_PROCESS, PROFILE_NAME } = await import("../apps/agents/flue/src/sandboxes/browser-engine.ts");

let seq = 0;

function sandboxModel(handlers) {
  const commands = [];
  const sandbox = {
    sandboxId: `sbx-${++seq}`,
    commands: {
      async run(cmd) {
        commands.push(cmd);
        for (const [pattern, answer] of handlers) {
          if (pattern.test(cmd)) return answer(cmd);
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
    files: { async makeDir() {}, async write() {} },
    expose: async (port) => ({ origin: `https://${port}-host.test`, headers: {} }),
  };
  return { sandbox, commands };
}

const exit = (code, stdout = "") => {
  if (code === 0) return { exitCode: 0, stdout, stderr: "" };
  throw new CommandExitError({ exitCode: code, stdout, stderr: "" });
};
const timeout = () => {
  throw new CommandTimeoutError(30_000);
};
const PLAYWRIGHT = /import playwright\.sync_api/;
const PIP = /pip3 install/;
const XVFB = /which Xvfb/;

test("a Playwright check that timed out is a busy computer, not a missing package", async () => {
  const { sandbox, commands } = sandboxModel([[PLAYWRIGHT, timeout]]);
  await expect(browser.ensureToolkit(sandbox)).rejects.toThrow(browser.BUSY_MESSAGE);
  expect(commands.some((c) => PIP.test(c))).toBe(false);
});

test("a Playwright check that exited non-zero installs it", async () => {
  const { sandbox, commands } = sandboxModel([[PLAYWRIGHT, () => exit(1)]]);
  await browser.ensureToolkit(sandbox);
  expect(commands.filter((c) => PIP.test(c))).toHaveLength(1);
});

test("a Playwright check that exited zero installs nothing", async () => {
  const { sandbox, commands } = sandboxModel([]);
  await browser.ensureToolkit(sandbox);
  expect(commands.some((c) => /install/.test(c))).toBe(false);
});

test("an Xvfb check that timed out is a busy computer too", async () => {
  const { sandbox, commands } = sandboxModel([[XVFB, timeout]]);
  await expect(browser.ensureToolkit(sandbox)).rejects.toThrow(browser.BUSY_MESSAGE);
  expect(commands.some((c) => /apt-get/.test(c))).toBe(false);
});

const LIST = /pgrep -af/;
const STOP = /for N in /;

test("the sweep stops an idle view's browser and leaves a recently used one", async () => {
  const idle = Math.floor(browser.VIEW_IDLE_MS / 1000) + 60;
  const { sandbox, commands } = sandboxModel([
    [LIST, () => exit(0, `view 10 ${idle}\nview 11 30\n`)],
    [STOP, () => exit(0, "stopped 10\n")],
  ]);
  expect(await browser.stopIdleViews(sandbox)).toEqual([10]);
  const stop = commands.find((c) => STOP.test(c));
  expect(stop).toMatch(/for N in 10; do/);
  // The stop re-reads the stamp under the view's lock, by its own patterns.
  expect(stop).toContain("flock");
  expect(stop).toContain(`[${ENGINE_PROCESS[0]}]${ENGINE_PROCESS.slice(1)}.*-profile /home/user/.config/${PROFILE_NAME}-$N `);
  expect(stop).toContain('[b]rowser[.]py $N ');
  // Nothing of the desktop itself is touched.
  expect(stop).not.toMatch(/Xvfb|xfce|x11vnc|novnc/i);
});

test("a view with no use on record counts as idle", async () => {
  const { sandbox, commands } = sandboxModel([
    [LIST, () => exit(0, "view 13 never\nview 14 5\n")],
    [STOP, () => exit(0, "stopped 13\n")],
  ]);
  expect(await browser.stopIdleViews(sandbox)).toEqual([13]);
  expect(commands.find((c) => STOP.test(c))).toMatch(/for N in 13; do/);
});

test("the sweep sends no stop when every view was used recently", async () => {
  const half = Math.floor(browser.VIEW_IDLE_MS / 2000);
  const { sandbox, commands } = sandboxModel([[LIST, () => exit(0, `view 10 5\nview 11 ${half}\n`)]]);
  expect(await browser.stopIdleViews(sandbox)).toEqual([]);
  expect(commands.some((c) => STOP.test(c))).toBe(false);
});

test("a view used again after a stop runs the browser stage, on the same stream", async () => {
  const idle = Math.floor(browser.VIEW_IDLE_MS / 1000) + 60;
  const { sandbox, commands } = sandboxModel([
    [/view\.sh/, () => exit(0, "10 secretpw\n")],
    [/x11vnc/, () => exit(0, "4242\n")],
    [/\/health/, () => exit(0, '{"ok": true, "pages": 1}')],
    // The browser stage ends with the launch request to the daemon.
    [/\/act/, () => exit(0, '{"ok": true, "output": ""}')],
    [LIST, () => exit(0, `view 10 ${idle}\n`)],
    [STOP, () => exit(0, "stopped 10\n")],
  ]);
  const first = await browser.ensureMateView(sandbox, "mates:ea", "Executive Assistant", { browser: true });
  expect(first.browser).toBe(true);

  expect(await browser.stopIdleViews(sandbox)).toEqual([10]);

  // The owner's stream (a desktop-only check) still finds the view as it was.
  commands.length = 0;
  const shown = await browser.ensureMateView(sandbox, "mates:ea", "Executive Assistant");
  expect(shown.streamUrl).toBe(first.streamUrl);
  expect(commands.some((c) => /view\.sh/.test(c))).toBe(false);

  // A browser action does not trust the old daemon; it runs the browser stage.
  commands.length = 0;
  const again = await browser.ensureMateView(sandbox, "mates:ea", "Executive Assistant", { browser: true });
  const viewSh = commands.find((c) => /view\.sh/.test(c));
  // The daemon's stamp is the third argument; the browser stage is the last.
  expect(viewSh).toMatch(/ browser$/);
  expect(commands.some((c) => /\/health/.test(c))).toBe(false);
  expect(again.browser).toBe(true);
  expect(again.streamUrl).toBe(first.streamUrl);
});

test("a browser action's health check stamps the view as used", async () => {
  const { sandbox, commands } = sandboxModel([
    [/view\.sh/, () => exit(0, "12 pw\n")],
    [/\/health/, () => exit(0, '{"ok": true, "pages": 1}')],
    // The browser stage ends with the launch request to the daemon.
    [/\/act/, () => exit(0, '{"ok": true, "output": ""}')],
  ]);
  await browser.ensureMateView(sandbox, "mates:jack", "Jack", { browser: true });
  commands.length = 0;
  await browser.ensureMateView(sandbox, "mates:jack", "Jack", { browser: true });
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatch(/flock .*touch \/home\/user\/\.mate\/used-12\) 8>\/home\/user\/\.mate\/view-12\.lock; curl/);
});
