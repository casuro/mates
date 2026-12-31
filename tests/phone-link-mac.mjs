// The Mac's end of the phone link as the app has it (apps/desktop/electron/phone-link), on 127.0.0.1, with stand-ins for the mates behind it; and a
// phone's end made from the shared files, for the tests of the Mac's. `startMac()` is also what the iPhone app's own client is tested against.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPhoneLink } from "../apps/desktop/electron/phone-link/index.cjs";
import { beginHandshake } from "../apps/web/src/lib/phone-link/noise.ts";

// From their source, or the one file the app reads, where PHONE_LINK_PARTS names it (phone-link-built.test.mjs).
export const parts = await import(process.env.PHONE_LINK_PARTS ?? "../apps/desktop/scripts/phone-link-parts.mjs");
const { primitives, readInvite } = parts;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (check, what = "it") => { for (const end = Date.now() + 5000; Date.now() < end;) { const v = await check(); if (v) return v; await sleep(5); } throw new Error(`waited too long for ${what}`); };

const base = { home: "mac", host: "dynamic", job: "Chase invoices", face: "penguin", agent: "claude", avatar: { id: "a1" }, createdAt: 1, status: "idle", doing: null, since: null, unread: false, problem: null, can: {}, removes: ["mac"] };
/** Two mates of this Mac, the second also in the cloud, and one of the cloud alone. */
const MATES = () => [{ ...base, id: "mila", name: "Mila", sides: ["mac"] }, { ...base, id: "june", name: "June", sides: ["mac", "cloud"] }, { ...base, id: "cara", name: "Cara", home: "cloud", sides: ["cloud"] }];
const NEEDS = () => [
  { id: "n1", mateId: "mila", at: 10, kind: "approve", title: "Press “Send”", site: "mail.example", why: "It is late.", always: null, fields: [{ label: "To", value: "dana@example.com" }], outside: { agent: "x", kind: null } },
  { id: "n2", mateId: "june", at: 11, kind: "approve", title: "Open the shop", always: "Always open shop.example" },
  { id: "n3", mateId: "mila", at: 12, kind: "takeover", title: "Sign in to Trello" },
  { id: "n4", mateId: "cara", at: 13, kind: "question", title: "Which week?" },
];
const CHATS = () => ({
  mila: [{ id: "i1", at: 1, kind: "user", text: "Who owes us money?", by: "person_1" }, { id: "i2", at: 2, kind: "step", text: "Read 14 invoices", app: "app1" }, { id: "i3", at: 3, kind: "user", text: "for the mate alone", event: true }, { id: "i4", at: 4, kind: "mate", text: "**Three** invoices are late." }],
  june: [{ id: "j1", at: 5, kind: "mate", text: "Good morning." }], cara: [{ id: "c1", at: 6, kind: "mate", text: "a secret of the cloud" }],
});

/**
 * The Mac, listening. What it hands back:
 *   link        createPhoneLink's own calls: get, set, allow(id, yes), remove(id), look, hear, notice, showCode ...
 *   world       { mates, needs, chats }, to change; then `tell()` as main.cjs does when the state changed
 *   did         what was asked of the stand-in handlers: [name, ...args]
 *   invite()    shows a new code and gives the `mates://mac?...` text of it (hosts: 127.0.0.1)
 *   allow(yes)  waits until a phone asks to be let in, and answers it
 *   say(mateId, item)  an item in a chat, kept and told; clear(mateId)
 *   pushes      the bodies sent to Expo; `expo.answer` makes the answer
 *   again()     quits it and starts it anew on the same files
 *   stop()      ends it and removes its files
 * `more` goes to createPhoneLink: { limits, codeMs, page, alive, now }.
 */
export async function startMac(more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-link-")), file = path.join(dir, "phones"), locked = { open: true };
  const secrets = { available: () => locked.open, encrypt: (t) => `locked:${Buffer.from(t).toString("base64")}`, decrypt: (k) => { if (!k.startsWith("locked:")) throw new Error("no"); return Buffer.from(k.slice(7), "base64").toString(); } };
  const world = { mates: MATES(), needs: NEEDS(), chats: CHATS() }, did = [], pushes = [], views = [], front = new Set(), changes = { n: 0 };
  const expo = { answer: (all) => ({ data: all.map((_, i) => ({ status: "ok", id: `t${i}` })) }) };
  const state = () => ({ mates: world.mates, needs: world.needs, agents: { claude: { installed: true, ok: true }, codex: { installed: true, ok: true } }, cloud: { account: { email: "me@example.com" } }, ...world.more });
  let n = 0;
  const mac = {
    dir, file, world, did, pushes, views, front, expo, changes, locked,
    tell: () => mac.link.look(state()),
    say(mateId, item) { const one = { id: `s${++n}`, at: Date.now(), kind: "mate", ...item }, list = world.chats[mateId], at = list.findIndex((i) => i.id === one.id); if (at < 0) list.push(one); else list[at] = one; mac.link.hear("on:item", mateId, one); return one; },
    clear(mateId) { world.chats[mateId] = []; mac.link.hear("on:cleared", mateId); },
    async invite() { const { url } = await mac.link.showCode(); return url; },
    async allow(yes = true) { const { id } = await until(() => mac.link.get().asking, "somebody to ask"); mac.link.allow(id, yes); },
    async again(on = more) { await mac.link.close(); mac.link = make(on); await mac.link.start(); },
    async stop() { await mac.link.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
  const handlers = {
    chat: async (id) => { did.push(["chat", id]); return [...world.chats[id]]; },
    older: async (id) => { did.push(["older", id]); return false; },
    update: async (id, patch) => { did.push(["update", id, patch]); }, send: async (id, text) => { if (world.refuses) throw new Error(world.refuses); did.push(["send", id, text]); mac.say(id, { kind: "user", text }); },
    stop: async (id) => { did.push(["stop", id]); }, seen: async (id) => { did.push(["seen", id]); world.mates = world.mates.map((m) => (m.id === id ? { ...m, unread: false } : m)); mac.tell(); },
    answer: async (id, reply) => { did.push(["answer", id, reply]); world.needs = world.needs.filter((x) => x.id !== id); mac.tell(); },
    remove: async (id) => { did.push(["remove", id]); }, "apps.remove": async () => { did.push(["apps.remove"]); },
  };
  mac.handlers = handlers;
  const make = (on) => createPhoneLink({
    file, secrets, parts, host: "127.0.0.1", name: () => "Test Mac", hosts: () => ["127.0.0.1"], state, handlers: () => handlers, chatOf: (m) => world.chats[m.id] ?? [], viewed: (ids) => views.push(ids), seen: (id) => front.has(id), changed: () => { changes.n++; },
    fetch: async (url, { body }) => { const said = JSON.parse(body); pushes.push({ url, said }); return new Response(JSON.stringify(url.endsWith("send") ? expo.answer(said) : expo.receipts?.(said) ?? { data: {} })); }, ...on,
  });
  mac.link = make(more);
  await mac.link.set(true);
  return mac;
}

const encode = (v) => new TextEncoder().encode(JSON.stringify(v)), decode = (b) => JSON.parse(new TextDecoder().decode(b));

/**
 * A phone, as the protocol has it. `invite`: the text of the QR code. `known: true`: it leaves the code out. Resolves once the Mac has answered the
 * handshake, with { welcome, ask(call, ...args), news, until(check), closed, close() }; `quiet`: it does not say `ready`.
 */
export async function phone(invite, { keys = primitives.keyPair(), name = "Ada's iPhone", known = false, quiet = false, code, v = 1, socket, origin } = {}) {
  const at = readInvite(invite), hello = { v, name, ...(known ? {} : { code: code ?? at.code }) };
  const begun = beginHandshake(primitives, keys, new Uint8Array(Buffer.from(at.key, "base64url")), new TextEncoder().encode(parts.PROLOGUE), encode(hello));
  const ws = socket ?? new WebSocket(`ws://${at.hosts[0]}:${at.port}${parts.PATH}`, origin ? { headers: { origin } } : undefined), asked = new Map(), its = { keys, ws, first: begun.first, news: [], said: [], closed: null, channel: null, welcome: null };
  ws.binaryType = "arraybuffer";
  let id = 0;
  const over = new Promise((resolve) => { ws.addEventListener("close", (e) => { its.closed = e.code; for (const no of asked.values()) no.reject(new Error("closed")); resolve(e.code); }); });
  ws.addEventListener("error", () => {});
  const answered = new Promise((resolve) => {
    ws.addEventListener("message", ({ data }) => {
      const bytes = new Uint8Array(data);
      if (!its.channel) { const { payload, channel } = begun.finish(bytes); its.channel = channel; its.welcome = decode(payload); if (!quiet && ["ok", "waiting"].includes(its.welcome.status)) its.write({ t: "ready" }); return resolve(); }
      const m = decode(its.channel.read(bytes));
      its.said.push(m);
      if (m.t === "news") its.news.push(m.news);
      if (m.t === "answer") { const { resolve: yes, reject: no } = asked.get(m.id); asked.delete(m.id); if ("error" in m) no(new Error(m.error)); else yes(m.value); }
    });
  });
  its.write = (m) => ws.send(its.channel.write(encode(m)));
  its.ask = (call, ...args) => new Promise((resolve, reject) => { asked.set(++id, { resolve, reject }); its.write({ t: "ask", id, call, args }); });
  its.until = (check, what) => until(() => check(its), what);
  its.over = over;
  its.close = async () => { ws.close(); await over; };
  await new Promise((resolve) => { if (ws.readyState === 1) resolve(); ws.addEventListener("open", resolve); void over.then(resolve); });
  if (its.closed === null) { ws.send(begun.first); await Promise.race([answered, over]); }
  return its;
}

/** One that was let in. */
export async function paired(mac, more) {
  const p = await phone(await mac.invite(), more);
  await mac.allow();
  await p.until((x) => x.said.some((m) => m.t === "allowed"), "being let in");
  return p;
}
