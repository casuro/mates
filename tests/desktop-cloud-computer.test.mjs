import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { DESECBCipher } from "../apps/desktop/node_modules/@novnc/novnc/core/crypto/des.js";
import { PHONE_CREDITS_PER_MINUTE, phonePriceCents } from "../apps/web/convex/lib/matePhone.ts";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

setDefaultTimeout(30_000); // a busy computer: everything here waits for what happens, and not for a time
const secrets = { encrypt: (t) => t, decrypt: (t) => t };
let dir, s, cloud, told, vnc;

/** A VNC server as the one in a mate's computer: it has a password, and says back what it is sent after the check. */
function vncServer(password) {
  const v = { got: [], asked: 0, sockets: new Set(), password };
  const right = (challenge) => { // worked out by noVNC's own code, which has VNC's order of bits built in
    const key = new Uint8Array(8).map((_, i) => v.password.charCodeAt(i) || 0);
    return Buffer.from(DESECBCipher.importKey(key, { name: "DES-ECB" }, false, ["encrypt"]).encrypt({ name: "DES-ECB" }, challenge));
  };
  v.server = Bun.serve({
    port: 0,
    fetch(req, server) { v.asked++; v.path = new URL(req.url).pathname; return server.upgrade(req, { data: { at: "version" } }) ? undefined : new Response("no", { status: 400 }); },
    websocket: {
      open(ws) { v.sockets.add(ws); ws.send(Buffer.from("RFB 003.008\n")); },
      close(ws) { v.sockets.delete(ws); },
      message(ws, m) {
        const { data } = ws;
        if (data.at === "version") { expect(m.toString()).toBe("RFB 003.008\n"); data.at = "kind"; ws.send(Buffer.from([1, 2])); }
        else if (data.at === "kind") { expect([...m]).toEqual([2]); data.at = "answer"; data.challenge = randomBytes(16); ws.send(data.challenge); }
        else if (data.at === "answer") { const ok = right(data.challenge).equals(Buffer.from(m)); data.at = "in"; ws.send(Buffer.from([0, 0, 0, ok ? 0 : 1])); if (!ok) ws.close(); }
        else { v.got.push(...m); ws.send(Buffer.from(["got", m.length].join(" "))); }
      },
    },
  });
  v.address = (sandbox) => `http://localhost:${v.server.port}/vnc.html?box=${sandbox}&password=${v.password}`;
  return v;
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-cloud-")); s = standIn(); vnc = vncServer("s3cret-and-long");
  told = { screens: [], data: [], phones: [], calls: [] };
  cloud = createCloud({ dir, secrets, server: SERVER, clients: s.clients, fetch: s.fetch, openLink: (u) => s.opened.push(u), on: {
    screen: (id, x) => told.screens.push([id, x]), screenData: (c, b) => told.data.push([c, b && Buffer.from(b)]), phone: (id, p) => told.phones.push([id, p]), calls: (id, l) => told.calls.push([id, l]) } });
  cloud.start();
  const done = cloud.signIn();
  await until(() => s.opened.length);
  cloud.openUrl(s.back());
  await done;
  await until(() => cloud.state().link === "ready");
  s.opened.length = 0;
});
afterEach(async () => { await cloud.close(); vnc.server.stop(true); fs.rmSync(dir, { recursive: true, force: true }); });

const up = (sandboxId = "box1") => { s.set("mates/index:list", [s.mate("m1", { name: "Mia", screen: { streamUrl: vnc.address("box1") } }), s.mate("m2", { name: "Max" })]); s.set("mates/workspace:getMine", { status: "running", sandboxId, streamUrl: "https://secret.test", updatedAt: 1 }); };
const heard = (c) => Buffer.concat(told.data.filter(([id, b]) => id === c && b).map(([, b]) => b)).toString("latin1");

test("the screen is asleep, starting and there as the server has it", async () => {
  expect(cloud.state().can).toMatchObject({ computer: true, phone: true });
  expect(await cloud.screen.get("m1")).toMatchObject({ state: "asleep" });
  await expect(cloud.screen.connect("m1")).rejects.toThrow("asleep");
  s.set("mates/workspace:getMine", { status: "starting", updatedAt: 1 });
  expect(told.screens.at(-1)[1].state).toBe("starting");
  up("another"); // the address is of a computer that is gone
  expect((await cloud.screen.get("m1")).state).toBe("asleep");
  up();
  const { state, view } = await cloud.screen.get("m1");
  expect(state).toBe("ready");
  expect(told.screens.at(-1)).toEqual(["m1", { state: "ready", view }]);
  await cloud.chat("m2");
  await cloud.send("m2", "Go");
  expect((await cloud.screen.get("m2")).state).toBe("starting"); // at work, and the computer is up
});

test("the window is given the screen without its password, and clicks go back", async () => {
  up();
  const c = await cloud.screen.connect("m1");
  expect(vnc.path).toBe("/websockify");
  expect(heard(c)).toBe("RFB 003.008\n");
  await cloud.screen.write(c, new TextEncoder().encode("RFB 003.008\n"));
  expect(heard(c).slice(12)).toBe("\x01\x01"); // no password is asked for
  await cloud.screen.write(c, new Uint8Array([1]));
  expect(heard(c).slice(14)).toBe("\0\0\0\0");
  await cloud.screen.write(c, new Uint8Array([1])); // ClientInit: the first the server hears of the window
  await until(() => heard(c).endsWith("got 1"));
  expect(vnc.got).toEqual([1]);
  const everything = JSON.stringify([told.screens, cloud.state()]) + heard(c);
  expect(everything).not.toMatch(/s3cret|localhost|secret\.test/);
  await cloud.close();
  for (const f of fs.readdirSync(dir)) if (f !== "chats") expect(fs.readFileSync(path.join(dir, f), "utf8")).not.toMatch(/s3cret|secret\.test/);
});

test("one screen is watched at a time, and none once the window looks elsewhere", async () => {
  up();
  const a = await cloud.screen.connect("m1"), b = await cloud.screen.connect("m1");
  expect(told.data.filter(([, d]) => d === null)).toEqual([[a, null]]);
  await cloud.screen.write(a, new Uint8Array(20)); // too late
  cloud.leave();
  expect(told.data.at(-1)).toEqual([b, null]);
  await until(() => vnc.sockets.size === 0);
  const c = await cloud.screen.connect("m1");
  for (const ws of vnc.sockets) ws.close(); // it drops
  await until(() => told.data.at(-1)[0] === c && told.data.at(-1)[1] === null);
  vnc.password = "changed";
  const quiet = console.error; console.error = () => {};
  await expect(cloud.screen.connect("m1")).rejects.toThrow("could not be opened");
  console.error = quiet;
});

const LINE = { configured: true, needsApproval: false, upgradeUrl: "/settings/billing", eligibility: { ok: true, billing: "stripe" }, line: null };

test("the phone is told as the server has it", async () => {
  s.db["mates/phone:line"] = LINE;
  s.db["mates/phoneRequests:forMate"] = null;
  s.db["mates/phone:calls"] = [{ _id: "c1", _creationTime: 1, livekitRoom: "room", direction: "inbound", role: "guest", otherParty: "+14155550142", startedAt: 5, seconds: 9, outcome: "message", transcriptLines: 1 }];
  s.db["mates/phone:call"] = { transcript: [{ speaker: "mate", text: "Hello", at: 1 }] };
  expect(await cloud.phone.get("m1")).toEqual({ unavailable: null, line: null, price: { cents: phonePriceCents("monthly"), interval: "monthly", creditsPerMinute: PHONE_CREDITS_PER_MINUTE }, ineligible: null, upgradeUrl: "https://app.test/settings/billing", request: null });
  s.set("mates/phone:line", { ...LINE, line: { id: "n1", status: "active", phoneNumber: "+14155550123", ownerCallerNumber: null, ownerVerifiedAt: null, verifying: false, hasPin: true, pinLockedUntil: null, enabledAt: 1, releaseAt: null } });
  expect(told.phones.at(-1)[1].line).toEqual({ status: "active", phoneNumber: "+14155550123", ownerCallerNumber: null, verifying: false, hasPin: true, pinLockedUntil: null, releaseAt: null });
  expect(await cloud.phone.calls("m1")).toEqual([{ id: "c1", direction: "inbound", role: "guest", otherParty: "+14155550142", startedAt: 5, seconds: 9, outcome: "message", transcriptLines: 1 }]);
  expect(await cloud.phone.said("m1", "c1")).toEqual([{ speaker: "mate", text: "Hello" }]);
  // Buying is not set up on the server: no number to be had, but one there already stays as it is.
  s.set("mates/phone:line", { ...LINE, configured: false });
  expect(told.phones.at(-1)[1]).toMatchObject({ unavailable: "Phone numbers are not switched on for this deployment yet.", line: null });
  s.set("mates/phone:line", { ...LINE, configured: false, line: { id: "n1", status: "active", phoneNumber: "+14155550123" } });
  expect(told.phones.at(-1)[1]).toMatchObject({ unavailable: null, line: { phoneNumber: "+14155550123" } });
});

test("a number is bought once for one click, and a lost line is not a second try", async () => {
  const order = { phoneNumber: "+14155550123", areaCode: "415" }, bought = () => s.called("mates/phoneActions:request");
  s.does = () => ({ status: "active", phoneNumber: "+14155550124", substituted: true });
  expect(await cloud.phone.buy("m1", order)).toEqual({ status: "bought", phoneNumber: "+14155550124", substituted: true });
  expect(bought()).toEqual([{ mateId: "m1", ...order, agreed: true }]);
  s.does = () => ({ status: "pending" });
  expect(await cloud.phone.buy("m1", order)).toEqual({ status: "pending" });
  s.does = () => { throw new Error("Connection lost while action was in flight"); };
  await expect(cloud.phone.buy("m1", order)).rejects.toThrow("not known whether the number was bought");
  s.does = () => { throw Object.assign(new Error("x"), { data: "The card on file was declined, so no number was bought." }); };
  await expect(cloud.phone.buy("m1", order)).rejects.toThrow("The card on file was declined, so no number was bought.");
  expect(bought().length).toBe(4);
});

test("a card is added in the person's own browser", async () => {
  s.does = () => ({ url: "https://checkout.test/x" });
  expect(await cloud.phone.addCard("m1")).toBeUndefined();
  expect(s.opened).toEqual(["https://checkout.test/x"]);
  s.does = () => ({ code: "123456", expiresAt: 9, callNumber: "+1" });
  expect(await cloud.phone.verify("m1")).toEqual({ code: "123456", expiresAt: 9 });
});
