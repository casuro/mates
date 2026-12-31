import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { isBuiltin } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as source from "../apps/desktop/scripts/phone-link-parts.mjs";
import { build } from "../apps/desktop/node_modules/vite/dist/node/index.js";

// The one file the app reads for the phone link, built with the app's own config, and used as the app does: by Node, with the real ws, which bun has
// its own stand-in for.
setDefaultTimeout(60_000);
const app = fileURLToPath(new URL("../apps/desktop", import.meta.url)), dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-link-built-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const made = await build({ root: app, configFile: path.join(app, "vite.phone-link.config.mts"), logLevel: "silent", build: { outDir: dir } });
const [chunk] = [made].flat().flatMap((o) => o.output), files = Object.keys(chunk.modules).filter((id) => !id.startsWith("\0"));

test("it has everything the source has, asks for no package, and names no folder", () => {
  expect([...chunk.exports].sort()).toEqual(Object.keys(source).sort());
  expect([...chunk.code.matchAll(/\b(?:require|import)\(\s*["'`]([^"'`]+)["'`]\s*\)/g)].map((m) => m[1]).filter((id) => id === "ws" || !isBuiltin(id))).toEqual([]); // as scripts/dist-check.cjs looks
  expect(chunk.code).not.toContain(path.dirname(path.dirname(app)));
  expect(fs.readFileSync(path.join(app, ".gitignore"), "utf8")).toContain("electron/phone-link/parts.cjs");
  expect(JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8")).scripts.build).toContain("vite.phone-link.config.mts");
});

test("every package in it is in THIRD_PARTY_NOTICES.md with who made it", () => {
  const notices = fs.readFileSync(path.join(app, "THIRD_PARTY_NOTICES.md"), "utf8").split("## Packages of the iPhone link")[1].split(/^## /m)[0], flat = (t) => t.replace(/\s+/g, " ");
  const packages = new Set(files.flatMap((id) => /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1] ?? []));
  expect([...packages].sort()).toEqual(["@noble/ciphers", "@noble/curves", "@noble/hashes", "ws"]);
  for (const name of packages) {
    const part = notices.split(/^(?=### )/m).find((p) => p.startsWith(`### ${name}\n`));
    for (const [line] of fs.readFileSync(path.join(app, "node_modules", name, "LICENSE"), "utf8").matchAll(/^Copyright .*$/gm)) expect(flat(part)).toContain(line.trim());
  }
});

test("Node runs it: a phone is let in, asks, and is let go for a frame that is too large", () => {
  const script = path.join(dir, "try.mjs");
  fs.writeFileSync(script, `
    import { paired, parts, phone, startMac } from ${JSON.stringify(new URL("./phone-link-mac.mjs", import.meta.url).href)};
    const mac = await startMac({ limits: { handshake: 300 } }), p = await paired(mac), said = [];
    said.push((await p.ask("state")).mates.length);
    mac.world.chats.mila = Array.from({ length: 2000 }, (_, i) => ({ id: "m" + i, at: i, kind: "mate", text: "ü".repeat(900) }));
    said.push((await p.ask("chat", "mila")).length);
    const url = await mac.invite(), { port } = parts.readInvite(url);
    const knock = (data) => new Promise((r) => { const ws = new WebSocket("ws://127.0.0.1:" + port + "/phone"); let got = 0; ws.onopen = () => { if (data) ws.send(data); }; ws.onmessage = () => { got++; }; ws.onclose = () => r(got); ws.onerror = () => {}; });
    said.push(await knock(null), await knock(new Uint8Array(100)), await knock(new Uint8Array(1_000_000)));
    said.push((await phone(url, { code: "z".repeat(32) })).welcome.status);
    p.ws.send(new Uint8Array(parts.MAX_FRAME + 1)); await p.over;
    said.push(mac.link.get().phones[0].connected);
    const q = await phone(url, { keys: p.keys, known: true }); await q.ask("notify", "ExponentPushToken[a]", false); 
    await mac.link.notice({ mateId: "mila", kind: "done" }); said.push(mac.pushes.length); // it answers, so nothing is sent
    await mac.link.set(false); await q.over; await mac.stop();
    console.log(JSON.stringify(said));
  `);
  const ran = spawnSync("node", ["--no-warnings", script], { encoding: "utf8", timeout: 30_000, env: { ...process.env, PHONE_LINK_PARTS: path.join(dir, "parts.cjs") } });
  expect(ran.stderr).toBe("");
  expect(JSON.parse(ran.stdout)).toEqual([2, 1818, 0, 0, 0, "refused", false, 0]);
});
