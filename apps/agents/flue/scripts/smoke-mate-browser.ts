// The mate browser toolkit, end to end on one fresh computer, without Flue:
// the view comes up with the daemon and its browser, a page opens and
// snapshots, an idle sweep stops the browser and the next action brings it
// back. The computer is deleted at the end.
//
//   cd apps/agents/flue && bun run scripts/smoke-mate-browser.ts
//
// Needs the key of a provider (apps/agents/flue/.env). It runs a computer
// in that account for a few minutes, and pauses and resumes it in between.
import "../src/env";
import { chosenProvider, machines } from "../src/sandboxes/providers";
import { browserAct, ensureMateView, stopIdleViews } from "../src/sandboxes/browser";

const MATE = "smoke";
const NAME = "Smoke";
const KEY = "smoke-workspace";

function ok(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  if (!pass) process.exitCode = 1;
}

const TTL_MS = 15 * 60 * 1000;
console.log(`Booting a computer at ${chosenProvider()?.name}...`);
const booting = Date.now();
let sandbox = await machines.create({ kind: "desktop", timeoutMs: TTL_MS });
ok("the computer is up", await sandbox.isRunning(), `${Math.round((Date.now() - booting) / 1000)}s`);
try {
  const start = Date.now();
  const view = await ensureMateView(sandbox, MATE, NAME, { browser: true });
  ok("the view and its browser come up", view.browser, `:${view.display} in ${Math.round((Date.now() - start) / 1000)}s, Firefox ${view.chromeMajor}`);

  const page = await browserAct(KEY, sandbox, MATE, NAME, "open", { url: "https://example.com" });
  ok("a page opens and snapshots with references", /\br\d+\b/.test(page) && /example/i.test(page), page.split("\n")[0]);
  const link = /\b(r\d+)\b/.exec(page)?.[1];
  const clicked = await browserAct(KEY, sandbox, MATE, NAME, "click", { ref: link });
  ok("a click follows its link", /iana/i.test(clicked), clicked.split("\n")[0]);
  const shot = await browserAct(KEY, sandbox, MATE, NAME, "screenshot");
  ok("a screenshot comes back as base64 JPEG", shot.startsWith("/9j/"), `${shot.length} chars`);

  const stopped = await stopIdleViews(sandbox, undefined, 0);
  ok("the idle sweep stops the view's browser", stopped.includes(view.display), `stopped ${JSON.stringify(stopped)}`);
  const again = await browserAct(KEY, sandbox, MATE, NAME, "open", { url: "https://example.com" });
  ok("the browser comes back on the next action", /example/i.test(again));

  // The screen as the app shows it: the page and the websocket behind it.
  const reaches = async (streamUrl: string) => {
    const page = await fetch(streamUrl).then((res) => res.status, () => 0);
    const greeting = await new Promise<string>((resolve) => {
      const socket = new WebSocket(`wss://${new URL(streamUrl).host}/websockify`);
      socket.binaryType = "arraybuffer";
      socket.onmessage = (event) => { resolve(new TextDecoder().decode(event.data as ArrayBuffer).trim()); socket.close(); };
      socket.onerror = () => resolve("");
      setTimeout(() => resolve(""), 15_000);
    });
    return page === 200 && greeting.startsWith("RFB ");
  };
  ok("the screen is reached from outside", await reaches(view.streamUrl));

  // A login is a cookie in the browser's profile: it has to be there after a pause.
  await browserAct(KEY, sandbox, MATE, NAME, "open", { url: "https://httpbin.org/cookies/set/colour/blue" });
  await sandbox.files.write("/home/user/kept.txt", "kept");
  await sandbox.pause();
  const waking = Date.now();
  const awake = await machines.connect(sandbox.sandboxId, { timeoutMs: TTL_MS });
  if (!awake) throw new Error("the computer did not come back");
  sandbox = awake;
  ok("it is resumed as itself", (await sandbox.files.read("/home/user/kept.txt")) === "kept", `${Math.round((Date.now() - waking) / 1000)}s`);
  const back = await ensureMateView(sandbox, MATE, NAME, { browser: true });
  ok("the same view comes back", back.display === view.display && back.streamUrl === view.streamUrl, `${Math.round((Date.now() - waking) / 1000)}s`);
  ok("its screen is reached again", await reaches(back.streamUrl));
  const cookies = await browserAct(KEY, sandbox, MATE, NAME, "open", { url: "https://httpbin.org/cookies" });
  ok("the browser still has its cookie", /blue/.test(cookies));
} finally {
  await sandbox.kill();
  console.log("Computer deleted.");
}
