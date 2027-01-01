import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import net from "node:net";
import { hostsOf } from "../apps/desktop/electron/phone-link/hosts.cjs";
import { mayBePhone } from "../apps/desktop/electron/phone-link/line.cjs";
import { sentenceOf } from "../apps/desktop/electron/phone-link/calls.cjs";
import { wording } from "../apps/desktop/electron/phone-link/push.cjs";
import { paired, parts, phone, sleep, startMac, until } from "./phone-link-mac.mjs";

// The Mac's end of the phone link (apps/desktop/electron/phone-link), spoken to over real sockets by a phone made from the shared files.

setDefaultTimeout(20_000);
let mac = null;
const start = async (more) => (mac = await startMac(more));
afterEach(async () => { await mac?.stop(); mac = null; });
const TOKEN = "ExponentPushToken[abc-123_x]";
const allowed = (p) => p.said.some((m) => m.t === "allowed");

// ---- who is let in ----

test("off, nothing listens; on, it does, and off again everything is closed", async () => {
  await start();
  const url = await mac.invite(), { port } = parts.readInvite(url), p = await paired(mac);
  const knock = () => new Promise((r) => { const s = net.connect(port, "127.0.0.1", () => { s.destroy(); r(true); }); s.on("error", () => r(false)); });
  expect(await knock()).toBe(true);
  await mac.link.set(false);
  await p.over;
  expect(await knock()).toBe(false);
  expect(mac.link.get()).toMatchObject({ on: false, phones: [{ connected: false }] });
  expect(mac.link.showCode()).rejects.toThrow("Turn this on first.");
  await mac.link.set(true);
  expect((await phone(await mac.invite(), { keys: p.keys, known: true })).welcome.status).toBe("ok"); // on the port it had
  expect(parts.readInvite(await mac.invite()).port).toBe(port);
});

test("a new phone waits for a yes, asks nothing before, and is known from then on, also after a restart", async () => {
  await start();
  const url = await mac.invite(), p = await phone(url, { name: "Ada\u202e's\n iPhone " });
  expect(p.welcome).toEqual({ v: 1, name: "Test Mac", status: "waiting" });
  await until(() => mac.link.get().asking);
  expect(mac.link.get()).toMatchObject({ asking: { name: "Ada 's iPhone" }, phones: [] });
  expect(await mac.link.showCode()).toBe(null); // one at a time
  p.write({ t: "ping" });
  await p.until((x) => x.said.some((m) => m.t === "pong"));
  await mac.allow();
  await p.until(allowed);
  expect(mac.link.get()).toMatchObject({ asking: null, phones: [{ name: "Ada 's iPhone", connected: true }] });
  expect((await p.ask("state")).mac).toBe("Test Mac");
  expect(fs.readFileSync(mac.file, "utf8")).toStartWith("locked:");
  expect(fs.statSync(mac.file).mode & 0o777).toBe(0o600);

  await mac.again();
  await p.over;
  const back = await phone(url, { keys: p.keys, known: true });
  expect(back.welcome.status).toBe("ok");
  expect((await back.ask("state")).mates.length).toBe(2);
});

test("one that asks before it was let in is out", async () => {
  await start();
  const p = await phone(await mac.invite());
  p.write({ t: "ask", id: 1, call: "state", args: [] });
  await p.over;
  expect(p.said).toEqual([]);
});

test("refused: it is told so, closed, not kept, and its code is worth nothing any more", async () => {
  await start();
  const url = await mac.invite(), p = await phone(url);
  await mac.allow(false);
  await p.over;
  expect(p.said).toEqual([{ t: "refused" }]);
  expect(mac.link.get()).toMatchObject({ asking: null, phones: [] });
  expect((await phone(url, { keys: p.keys })).welcome.status).toBe("refused");
});

test("a code that is wrong, missing, used, too old, replaced or not on the screen any more lets nobody ask", async () => {
  await start({ codeMs: 300 });
  const refused = async (url, more) => { const p = await phone(url, more); expect(p.welcome.status).toBe("refused"); await p.over; expect(mac.link.get().asking).toBe(null); };
  const old = await mac.invite();
  await refused(old, { code: "x".repeat(32) });
  await refused(old, { known: true });
  const next = await mac.invite();
  await refused(old);
  mac.link.hideCode();
  await refused(next);
  const late = await mac.invite();
  await sleep(350);
  await refused(late);
  const used = await mac.invite();
  await phone(used); await mac.allow();
  await refused(used);
});

test("two bring the same code at once: the first that is really there is asked about, the other is refused", async () => {
  await start();
  const url = await mac.invite(), a = await phone(url, { name: "A", quiet: true }), b = await phone(url, { name: "B" });
  await until(() => mac.link.get().asking);
  a.write({ t: "ready" });
  await a.over;
  expect(a.said).toEqual([{ t: "refused" }]);
  expect(mac.link.get().asking.name).toBe("B");
  await mac.allow(); await b.until(allowed);
});

test("a first frame that is sent again by somebody else shows nobody anything, uses nothing up and closes nobody", async () => {
  await start({ limits: { handshake: 300 } });
  const url = await mac.invite(), at = parts.readInvite(url), first = await phone(url, { quiet: true }), changes = mac.changes.n;
  const replay = (frame) => new Promise((r) => { const ws = new WebSocket(`ws://127.0.0.1:${at.port}/phone`), got = []; ws.binaryType = "arraybuffer"; ws.onopen = () => ws.send(frame); ws.onmessage = (e) => { got.push(e.data); ws.send(new Uint8Array(40)); }; ws.onclose = () => r(got.length); });
  expect(await replay(first.first)).toBe(1); // an answer it cannot read
  await sleep(400);
  expect([mac.link.get().asking, mac.changes.n]).toEqual([null, changes]);
  const p = await phone(url);
  await mac.allow(); await p.until(allowed);
  const seen = mac.link.get().phones[0].seenAt;
  await replay(p.first); // its owner is known by now
  expect((await p.ask("state")).mac).toBe("Test Mac");
  expect(mac.link.get().phones[0].seenAt).toBe(seen);
});

test("put to sleep while it waits, it comes back to the same question, or finds that it was let in", async () => {
  await start();
  const url = await mac.invite(), p = await phone(url);
  const { id } = await until(() => mac.link.get().asking);
  await p.close();
  const again = await phone(url, { keys: p.keys });
  expect(again.welcome.status).toBe("waiting");
  expect(mac.link.get().asking.id).toBe(id);
  await again.close();
  await sleep(30);
  mac.link.allow(id, true);
  const back = await phone(url, { keys: p.keys });
  expect(back.welcome.status).toBe("ok");
  expect((await back.ask("chat", "june")).length).toBe(1);
});

test("nobody answers: the question goes away by itself", async () => {
  await start({ codeMs: 200 });
  const p = await phone(await mac.invite());
  await p.over;
  expect(p.said).toEqual([{ t: "refused" }]);
  expect(mac.link.get().asking).toBe(null);
});

test("another version is told so", async () => {
  await start();
  const p = await phone(await mac.invite(), { v: 2 });
  expect(p.welcome).toMatchObject({ v: 1, status: "version" });
  await p.over;
  expect(mac.link.get().asking).toBe(null);
});

test("removing a phone closes it at once, and it is a stranger again; a phone may leave by itself", async () => {
  await start();
  const p = await paired(mac);
  mac.link.remove(mac.link.get().phones[0].id);
  await p.over;
  expect(p.said.at(-1)).toEqual({ t: "refused" });
  expect((await phone(await mac.invite(), { keys: p.keys, known: true })).welcome.status).toBe("refused");
  const q = await paired(mac);
  expect(await q.ask("leave")).toBe(null);
  await q.over;
  expect(mac.link.get().phones).toEqual([]);
});

test("one phone has one connection: the new one takes the place of the old", async () => {
  await start();
  const p = await paired(mac), q = await phone(await mac.invite(), { keys: p.keys, known: true });
  await q.ask("state");
  await p.over;
  expect(mac.link.get().phones).toMatchObject([{ connected: true }]);
});

test("without the Keychain it cannot be used, and says so", async () => {
  await start();
  await mac.link.set(false);
  mac.locked.open = false;
  expect(mac.link.get().can).toBe(false);
  expect(mac.link.set(true)).rejects.toThrow("The Keychain is not available");
});

test("a port that is taken: another, and the phones that look for it there are named", async () => {
  await start();
  const p = await paired(mac), { port } = parts.readInvite(await mac.invite());
  await mac.link.close();
  const other = net.createServer().listen(port, "127.0.0.1");
  await new Promise((r) => other.on("listening", r));
  await mac.again();
  expect(parts.readInvite(await mac.invite()).port).not.toBe(port);
  expect(mac.link.get().phones[0].lost).toBe(true);
  await new Promise((r) => other.close(r));
  await mac.again();
  expect((await phone(await mac.invite(), { keys: p.keys, known: true })).welcome.status).toBe("ok");
  expect(parts.readInvite(await mac.invite()).port).toBe(port);
  expect(mac.link.get().phones[0].lost).toBeUndefined();
});

// ---- a hostile network ----

const raw = (port, text) => new Promise((resolve) => { let got = ""; const s = net.connect(port, "127.0.0.1", () => { if (text) s.write(text); }); s.on("data", (d) => { got += d; }); s.on("error", () => {}); s.on("close", () => resolve(got)); });
const upgrade = (path, more = "", host = "127.0.0.1:1") => `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${more}\r\n`;

test("web pages and other addresses are refused, and no compression is agreed on", async () => {
  await start({ limits: { handshake: 200 } });
  const { port } = parts.readInvite(await mac.invite());
  expect(await raw(port, upgrade("/phone", "Origin: https://evil.example\r\n"))).toStartWith("HTTP/1.1 403");
  expect(await raw(port, upgrade("/phone", "Origin: null\r\n"))).toStartWith("HTTP/1.1 403");
  expect(await raw(port, upgrade("/phone", "Origin: http://evil.example:1\r\n", "evil.example:1"))).toStartWith("HTTP/1.1 403");
  expect(await raw(port, upgrade("/other"))).toStartWith("HTTP/1.1 403");
  expect(await raw(port, "GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")).toContain("404");
  const good = await raw(port, upgrade("/phone", "Sec-WebSocket-Extensions: permessage-deflate\r\n"));
  expect(good).toStartWith("HTTP/1.1 101");
  expect(good.toLowerCase()).not.toContain("permessage-deflate");
});

test("the address a phone's own system names as its origin is the one it called, in numbers or of this network", () => {
  for (const host of ["192.168.1.5:47821", "adas-mac.local:47821", "100.101.102.103:47821"]) expect(mayBePhone({ host, origin: `http://${host}` })).toBe(true);
  expect(mayBePhone({ host: "192.168.1.5:47821" })).toBe(true);
  for (const [host, origin] of [["192.168.1.5:47821", "http://192.168.1.5"], ["192.168.1.5:47821", "http://192.168.1.5:3000"], ["evil.example:47821", "http://evil.example:47821"], ["a.local.evil.example:1", "http://a.local.evil.example:1"], ["192.168.1.5:1", "null"], [undefined, "http://"]]) expect(mayBePhone({ host, origin })).toBe(false);
});

test("silence, garbage, text and a first frame that is too large end the connection, and the Mac goes on", async () => {
  await start({ limits: { handshake: 200 } });
  const { port } = parts.readInvite(await mac.invite()), knock = (data) => new Promise((r) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/phone`); let got = 0; ws.onopen = () => { if (data) ws.send(data); }; ws.onmessage = () => { got++; }; ws.onclose = () => r(got); });
  expect(await raw(port)).toBe(""); // never says a word
  expect(await raw(port, "GET /phone HT")).toBe("");
  for (const data of [null, "hello", new Uint8Array(10), new Uint8Array(200), new Uint8Array(parts.MAX_FIRST_FRAME + 1), new Uint8Array(500_000)]) expect(await knock(data)).toBe(0);
  const p = await paired(mac);
  p.ws.send(new Uint8Array(100)); // not sealed with its key
  await p.over;
  const q = await phone(await mac.invite(), { keys: p.keys, known: true });
  for (const m of [[], "x", 5, null, { t: "what" }, { t: "ask", id: "1", call: "state", args: [] }, { t: "ask", id: 1, call: 5, args: [] }]) { const one = await phone(await mac.invite(), { keys: p.keys, known: true }); one.write(m); await one.over; }
  expect(q.closed).not.toBe(null);
});

test("how many knock at once, and how often one address is wrong, have an end; one that was let in does not count", async () => {
  await start({ limits: { each: 3, wrong: 4, wrongIn: 300 } });
  const p = await paired(mac), url = await mac.invite(), { port } = parts.readInvite(url);
  const open = () => new Promise((r) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/phone`); ws.onopen = () => r(ws); ws.onclose = () => r(null); ws.onerror = () => {}; });
  const three = [await open(), await open(), await open()];
  expect(three.every(Boolean)).toBe(true);
  expect(await open()).toBe(null);
  three.forEach((ws) => ws.close());
  await until(open);
  await sleep(50);
  for (let i = 0; i < 4; i++) { const q = await phone(url, { code: "y".repeat(32) }); await q.over; }
  expect(await open()).toBe(null);
  expect((await p.ask("state")).mac).toBe("Test Mac"); // who is in stays in
  await sleep(350);
  expect(await open()).not.toBe(null);
});

test("a phone that reads nothing, or says nothing for long, is let go", async () => {
  await start({ limits: { patience: 200 } });
  const p = await paired(mac);
  await p.over;
  expect(mac.link.get().phones).toMatchObject([{ connected: false }]);
  await mac.again({ limits: { behind: -1 } });
  const q = await phone(await mac.invite(), { keys: p.keys, known: true });
  void q.ask("state").catch(() => {});
  await q.over;
});

test("a phone that asks without end is let go", async () => {
  await start();
  const p = await paired(mac);
  for (let i = 0; i < 100; i++) void p.ask("state").catch(() => {});
  await p.over;
});

// ---- what a phone may ask ----

test("the state has the mates of this Mac, their needs, and no field more than the phone draws", async () => {
  await start();
  mac.world.mates[0].problem = "This chat could not be opened. The file is still there: /Users/ada/mates/chat.json";
  const p = await paired(mac), state = await p.ask("state");
  expect(Object.keys(state).sort()).toEqual(["mac", "mates", "needs"]);
  expect(state.mates.map((m) => m.id)).toEqual(["mila", "june"]);
  for (const m of state.mates) expect(Object.keys(m).sort()).toEqual(["doing", "face", "id", "job", "last", "name", "problem", "since", "status", "unread"]);
  expect(state.mates[0]).toMatchObject({ last: { text: "Three invoices are late.", at: 4 }, problem: "Something of this mate could not be opened. Look at it on your Mac." });
  expect(state.needs).toEqual([
    { id: "n1", mateId: "mila", at: 10, kind: "approve", title: "Press “Send”", site: "mail.example", why: "It is late.", always: null, fields: [{ label: "To", value: "dana@example.com" }] },
    { id: "n2", mateId: "june", at: 11, kind: "approve", title: "Open the shop", always: "Always open shop.example" },
    { id: "n3", mateId: "mila", at: 12, kind: "takeover", title: "Sign in to Trello" },
  ]);
});

test("a chat has no event, and nothing of who said it", async () => {
  await start();
  const p = await paired(mac);
  expect(await p.ask("chat", "mila")).toEqual([{ id: "i1", at: 1, kind: "user", text: "Who owes us money?" }, { id: "i2", at: 2, kind: "step", text: "Read 14 invoices" }, { id: "i4", at: 4, kind: "mate", text: "**Three** invoices are late." }]);
});

test("a mate of the cloud alone is never told of, and cannot be reached", async () => {
  await start();
  const p = await paired(mac);
  for (const [call, ...args] of [["chat"], ["older"], ["send", "hi"], ["stop"], ["seen"], ["inView"]]) await expect(p.ask(call, "cara", ...args)).rejects.toThrow("not on your Mac");
  expect(await p.ask("answer", "n4", { answer: "yes" })).toBe(null); // as one that is gone
  mac.say("cara", { text: "of the cloud" }); mac.clear("cara");
  mac.say("june", { text: "of both" });
  await p.until((x) => x.news.some((n) => n.kind === "item"));
  expect(mac.did).toEqual([]);
  expect(JSON.stringify(p.said)).not.toMatch(/cara|of the cloud/i);
  mac.world.mates[1].sides = ["cloud"]; mac.tell(); // its side here is gone
  await expect(p.ask("chat", "june")).rejects.toThrow("not on your Mac");
});

test("only the calls there are, with arguments of their kind", async () => {
  await start();
  const p = await paired(mac);
  for (const call of ["remove", "apps.remove", "constructor", "__proto__", "toString", ""]) await expect(p.ask(call, "mila")).rejects.toThrow("does not understand");
  for (const args of [["send", "mila", 5], ["answer", 5, {}], ["answer", "n1", { answer: "maybe" }], ["answer", "n1", null], ["notify", "https://x", true], ["notify", null, "yes"]]) await expect(p.ask(...args)).rejects.toThrow("does not understand");
  for (const id of [{}, null, "nobody", "x".repeat(500)]) await expect(p.ask("chat", id)).rejects.toThrow("not on your Mac");
  await expect(p.ask("send", "mila", "x".repeat(50_001))).rejects.toThrow("too long");
  await expect(p.ask("send", "mila", "   ")).resolves.toBe(null);
  expect(mac.did).toEqual([]);
  expect(await p.ask("send", "mila", "Yes please")).toBe(null);
  expect(await p.ask("stop", "mila")).toBe(null);
  expect(mac.did).toEqual([["send", "mila", "Yes please"], ["stop", "mila"]]);
});

test("a need: always only where it is offered, taking over never, one that is gone is no error", async () => {
  await start();
  const p = await paired(mac);
  await expect(p.ask("answer", "n1", { answer: "always" })).rejects.toThrow("only be allowed once");
  await expect(p.ask("answer", "n3", { answer: "yes" })).rejects.toThrow("at your Mac");
  expect(await p.ask("answer", "gone", { answer: "yes" })).toBe(null);
  expect(mac.did).toEqual([]);
  await p.ask("answer", "n2", { answer: "always", secret: 1 }); await p.ask("answer", "n1", { answer: "no", text: "Not today" });
  expect(mac.did).toEqual([["answer", "n2", { answer: "always" }], ["answer", "n1", { answer: "no", text: "Not today" }]]);
});

test("an error goes out only as the sentence written for the person", async () => {
  await start();
  const p = await paired(mac), fail = async (e) => { mac.handlers.stop = async () => { throw e; }; return await p.ask("stop", "mila").catch((x) => x.message); };
  expect(await fail(new Error("This mate is being removed."))).toBe("This mate is being removed.");
  for (const e of [new TypeError("x is undefined."), new Error("This chat could not be opened. The file is still there: /Users/ada/chat.json"), Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT", syscall: "open" }), new Error("oops"), "text"]) expect(await fail(e)).toBe("Something went wrong on your Mac. Try again.");
  expect(sentenceOf(new Error("See https://x.example/a."))).toBe("Something went wrong on your Mac. Try again.");
});

test("a chat too long for one answer begins later, and older brings the rest, each before the answer", async () => {
  await start({ page: 1500 });
  mac.world.chats.mila = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, at: i, kind: "mate", text: "x".repeat(100) }));
  const p = await paired(mac), got = (await p.ask("chat", "mila")).map((i) => i.id);
  expect(got).toEqual(["m7", "m8", "m9", "m10", "m11"]);
  const older = async () => { p.news.length = 0; const more = await p.ask("older", "mila"); return [more, ...p.news.filter((n) => n.kind === "item").map((n) => n.item.id)]; };
  expect(await older()).toEqual([true, "m2", "m3", "m4", "m5", "m6"]);
  expect(await older()).toEqual([true, "m0", "m1"]);
  expect(await older()).toEqual([false]);
});

// ---- what a phone is told ----

test("news: items as they are, the state only when it changed, a chat that was cleared", async () => {
  await start();
  const p = await paired(mac), kinds = () => p.news.map((n) => n.kind);
  await p.ask("state");
  mac.tell(); mac.tell(); await sleep(300);
  expect(kinds()).toEqual([]);
  const item = mac.say("mila", { text: "One" }); mac.say("mila", { id: item.id, text: "One two", by: "person_1" }); mac.say("mila", { kind: "user", text: "for the mate", event: true });
  await p.until((x) => x.news.some((n) => n.kind === "state"));
  expect(p.news.filter((n) => n.kind === "item")).toEqual([{ kind: "item", mateId: "mila", item: { id: item.id, at: expect.any(Number), kind: "mate", text: "One two" } }]);
  expect(p.news.at(-1).state.mates[0].last.text).toBe("One two");
  p.news.length = 0;
  mac.say("mila", { text: "gone in a moment" }); mac.clear("mila"); const after = mac.say("mila", { kind: "note", text: "New" });
  await p.until((x) => x.news.some((n) => n.kind === "state"));
  expect(p.news.slice(0, 2)).toEqual([{ kind: "cleared", mateId: "mila" }, { kind: "item", mateId: "mila", item: after }]);
  expect(p.news.at(-1).state.mates[0].last).toBe(null);
});

test("the last thing said does not have the chats read again at each change", async () => {
  let reads = 0;
  await start({ chatOf: () => { reads++; return [{ id: "a", at: 1, kind: "mate", text: "Hello" }]; } });
  const p = await paired(mac);
  await p.ask("state");
  for (let i = 0; i < 5; i++) { mac.world.mates[0].doing = `Step ${i}`; mac.tell(); await sleep(220); }
  expect(p.news.at(-1).state.mates[0].doing).toBe("Step 4");
  expect(reads).toBe(2); // once for each mate
});

test("the chat a phone looks at is in view until it looks away or is gone", async () => {
  await start();
  const p = await paired(mac);
  await p.ask("inView", "june");
  expect([mac.views.at(-1), mac.link.inView("june"), mac.link.inView("mila")]).toEqual([["june"], true, false]);
  await p.ask("inView", null);
  expect(mac.views.at(-1)).toEqual([]);
  await p.ask("inView", "mila"); await p.close();
  await until(() => !mac.link.inView("mila"));
  expect(mac.views.at(-1)).toEqual([]);
});

// ---- notifications ----

test("what a notification says: the mate's words only where they were asked for", () => {
  const done = { kind: "done", name: "Mila", said: "**Three** invoices\nare late" };
  expect(wording(done, false)).toEqual({ title: "Mila", body: "Sent you a reply." });
  expect(wording(done, true)).toEqual({ title: "Mila", body: "Three invoices are late" });
  expect(wording({ ...done, kind: "failed" }, true).body).toBe("Could not finish.");
  expect(wording({ kind: "needs", name: "Mila", said: "Press “Send”" }, false)).toEqual({ title: "Mila", body: "Needs you." });
  expect(wording({ kind: "needs", name: "Mila", said: "Press “Send”" }, true).body).toBe("Press “Send”");
});

test("sent to a phone that is not connected and gave a token, and to no other", async () => {
  await start();
  const p = await paired(mac), done = { mateId: "mila", kind: "done", title: "Mila", body: "a secret reply" };
  await mac.link.notice(done);
  await p.ask("notify", TOKEN, false);
  await mac.link.notice(done); // it is connected
  expect(mac.pushes).toEqual([]);
  await p.close(); await until(() => !mac.link.get().phones[0].connected);
  await mac.link.notice(done);
  expect(mac.pushes).toEqual([{ url: "https://exp.host/--/api/v2/push/send", said: [{ to: TOKEN, title: "Mila", body: "Sent you a reply.", sound: "default", data: { mateId: "mila", mac: true } }] }]);
  mac.pushes.length = 0;
  await mac.link.notice({ ...done, mateId: "cara" }); await mac.link.notice({ ...done, kind: "card" }); await mac.link.notice({ ...done, at: Date.now() - 120_000 });
  mac.front.add("mila"); await mac.link.notice(done); // the person reads it on the Mac
  expect(mac.pushes).toEqual([]);
  await mac.link.notice({ ...done, kind: "needs" });
  expect(mac.pushes.length).toBe(1);
});

test("a phone that is asleep still has its connection: it does not answer, so it is notified", async () => {
  await start({ alive: 100 });
  const p = await paired(mac);
  await p.ask("notify", TOKEN, true); await p.close();
  const url = await mac.invite(), at = parts.readInvite(url);
  // Its frames come through a line that stops carrying anything, as with an app that is put to sleep.
  let asleep = false;
  const line = net.createServer((a) => { const b = net.connect(at.port, "127.0.0.1"); a.on("data", (d) => { if (!asleep) b.write(d); }); b.on("data", (d) => { if (!asleep) a.write(d); }); for (const s of [a, b]) { s.on("error", () => {}); s.on("close", () => { a.destroy(); b.destroy(); }); } }).listen(0, "127.0.0.1");
  await new Promise((r) => line.on("listening", r));
  const q = await phone(url, { keys: p.keys, known: true, socket: new WebSocket(`ws://127.0.0.1:${line.address().port}/phone`) });
  await q.ask("state");
  await mac.link.notice({ mateId: "june", kind: "done", body: "Here it is" });
  expect(mac.pushes).toEqual([]);
  asleep = true;
  await mac.link.notice({ mateId: "june", kind: "done", body: "Here it is" });
  expect(mac.pushes.map((x) => x.said[0].body)).toEqual(["Here it is"]);
  line.close();
});

test("a token nobody is behind any more is dropped, at once or with the receipt; null stops them", async () => {
  await start({ receiptsAfter: 20 });
  const p = await paired(mac), notice = { mateId: "mila", kind: "needs", body: "x" }, gone = { status: "error", details: { error: "DeviceNotRegistered" } };
  const back = async (token) => { const q = await phone(await mac.invite(), { keys: p.keys, known: true }); await q.ask("notify", token, false); await q.close(); await until(() => !mac.link.get().phones[0].connected); };
  await p.close();
  const sent = async () => { mac.pushes.length = 0; await mac.link.notice(notice); return mac.pushes.length; };
  await back(TOKEN);
  mac.expo.receipts = ({ ids }) => ({ data: { [ids[0]]: gone } });
  expect(await sent()).toBe(1); await sleep(80); expect(await sent()).toBe(0);
  await back(TOKEN);
  mac.expo.answer = () => ({ data: [gone] });
  expect(await sent()).toBe(1); expect(await sent()).toBe(0);
  await back(TOKEN); await back(null);
  expect(await sent()).toBe(0);
});

// ---- where it can be found ----

test("the code names this Mac's name, its own network and Tailscale, and no network of its virtual machines", () => {
  const v4 = (address, internal = false) => [{ family: "IPv4", address, internal }, { family: "IPv6", address: "fe80::1", internal }];
  expect(hostsOf("Adas-Mac", { lo0: v4("127.0.0.1", true), en7: v4("10.0.0.9"), en0: v4("192.168.1.5"), bridge100: v4("192.168.64.1"), vmenet0: v4("192.168.65.1"), awdl0: v4("169.254.3.4"), en5: v4("169.254.1.1"), utun3: v4("10.8.0.2"), utun4: v4("100.101.102.103"), en9: v4("8.8.8.8") }))
    .toEqual(["Adas-Mac.local", "192.168.1.5", "10.0.0.9", "100.101.102.103"]);
  expect(hostsOf(null, {})).toEqual([]);
  expect(hostsOf("bad name", { en0: v4("172.16.0.1"), en1: v4("172.32.0.1") })).toEqual(["172.16.0.1"]);
  expect(hostsOf("Mac", Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`en${i}`, v4(`10.0.${i}.1`)]))).length).toBe(8);
});
