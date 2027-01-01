// The iPhone app's end of the phone link (apps/mobile/src/mac/link.ts): against a stand-in for the Mac with a clock of its own, and against the Mac
// app's real server (phone-link-mac.mjs).

import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { x25519 } from "../apps/mobile/node_modules/@noble/curves/ed25519.js";
import { macLink } from "../apps/mobile/src/mac/link.ts";
import { fromBase64Url, pairOf, primitives, toBase64Url } from "../apps/mobile/src/mac/primitives.ts";
import { answerHandshake } from "../apps/web/src/lib/phone-link/noise.ts";
import { PATIENCE_MS, PING_MS, PROLOGUE, readInvite } from "../apps/web/src/lib/phone-link/protocol.ts";
import { startMac, until } from "./phone-link-mac.mjs";

const P = primitives((n) => new Uint8Array(randomBytes(n)));
const encode = (v) => new TextEncoder().encode(JSON.stringify(v)), decode = (b) => JSON.parse(new TextDecoder().decode(b));
const buffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

/** Time that passes when it is told to. */
function handClock() {
  let now = 0, n = 0;
  const timers = new Map();
  return {
    now: () => now, after: (ms, run) => { timers.set(++n, { at: now + ms, run }); return n; }, cancel: (id) => timers.delete(id), pending: () => timers.size,
    pass(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        timers.delete(next[0]); now = next[1].at; next[1].run();
      }
      now = end;
    },
  };
}

/** Sockets that do what the test says, and a Mac behind those it names. */
function standIn(more = {}) {
  const clock = handClock(), mac = P.keyPair(), own = P.keyPair(), sockets = [], states = [], news = [], found = [];
  const socket = (url) => {
    const s = { url, host: new URL(url).hostname, sent: [], closed: false, onopen: null, onmessage: null, onclose: null, onerror: null, send(b) { if (s.closed) throw new Error("closed"); s.sent.push(b); }, close() { s.closed = true; } };
    /** The Mac answers its handshake. */
    s.greet = (status = "ok", v = 1) => {
      const got = answerHandshake(P, mac, new TextEncoder().encode(PROLOGUE), s.sent.shift());
      s.hello = decode(got.payload);
      const { second, channel } = got.answer(encode({ v, name: "Noor’s Mac", status }));
      s.channel = channel;
      s.onmessage({ data: buffer(second) });
    };
    s.tell = (m) => s.onmessage({ data: buffer(s.channel.write(encode(m))) });
    s.heard = () => s.sent.splice(0).map((b) => decode(s.channel.read(b)));
    sockets.push(s);
    return s;
  };
  const link = macLink({ hosts: ["a.local", "10.0.0.2"], port: 47821, key: mac.public, own, name: "Ada's iPhone", primitives: P, socket, clock, onState: (s) => states.push(s), onNews: (n) => news.push(n), onFound: (h, n) => found.push([h, n]), ...more });
  clock.pass(0);
  const ready = () => { const s = sockets.at(-1); s.onopen(); s.greet(); s.heard(); return s; };
  return { clock, sockets, states, news, found, link, ready };
}
const failure = (p) => p.then(() => null, (e) => e);
const ONE = { hosts: ["a.local"] }, CODE = "c".repeat(32);

test("a key is kept and read again, and randomness is only ever what was handed in", () => {
  const pair = P.keyPair();
  expect(fromBase64Url(toBase64Url(pair.secret))).toEqual(pair.secret);
  expect(pairOf(pair.secret)).toEqual(pair);
  expect(toBase64Url(pair.public)).toBe(toBase64Url(x25519.getPublicKey(pair.secret)));
  const real = globalThis.crypto.getRandomValues;
  globalThis.crypto.getRandomValues = () => { throw new Error("not on a phone"); };
  try { const a = P.keyPair(), b = P.keyPair(), box = [a.secret, new Uint8Array(12), a.public]; expect(P.open(...box, P.seal(...box, b.public))).toEqual(b.public); expect(P.dh(a.secret, b.public)).toEqual(P.dh(b.secret, a.public)); } finally { globalThis.crypto.getRandomValues = real; }
});

test("hosts are opened one shortly after the other, one is spoken to at a time, and the others are closed", () => {
  const { clock, sockets, states, found, link } = standIn({ code: CODE });
  expect(sockets.map((s) => s.url)).toEqual(["ws://a.local:47821/phone"]);
  clock.pass(300);
  const [a, b] = sockets;
  b.onopen(); a.onopen();
  expect([a.sent.length, b.sent.length]).toEqual([0, 1]);
  b.greet();
  expect(b.hello).toEqual({ v: 1, name: "Ada's iPhone", code: CODE });
  expect(b.heard()).toEqual([{ t: "ready" }]);
  expect([a.closed, b.closed]).toEqual([true, false]);
  expect(found).toEqual([["10.0.0.2", "Noor’s Mac"]]);
  expect(states).toEqual([{ at: "ready" }]);
  link.close();
  expect(clock.pending()).toBe(0);
});

test("the host that worked is asked first the next time", () => {
  expect(standIn({ first: "10.0.0.2" }).sockets[0].host).toBe("10.0.0.2");
});

test("somebody else at the address is left for the next host", () => {
  const { clock, sockets, link } = standIn();
  clock.pass(300);
  const [a, b] = sockets;
  a.onopen(); b.onopen();
  // It cannot even read the hello, and what it says is not from the Mac.
  expect(() => answerHandshake(P, P.keyPair(), new TextEncoder().encode(PROLOGUE), a.sent[0])).toThrow();
  a.onmessage({ data: new ArrayBuffer(90) });
  expect(a.closed).toBe(true);
  b.greet();
  expect(link.state()).toEqual({ at: "ready" });
});

test("one that says nothing is given up, and text is no answer", () => {
  const { clock, sockets, link } = standIn();
  clock.pass(300);
  sockets[0].onopen(); sockets[1].onopen();
  clock.pass(4_000);
  expect(sockets[0].closed).toBe(true);
  sockets[1].onmessage({ data: "hello" });
  expect(link.state()).toEqual({ at: "offline" });
});

test("not found: offline, and tried again after growing pauses, or at once when woken", () => {
  const { clock, sockets, states, link } = standIn(ONE), tries = [];
  for (let i = 0; i < 6; i++) { sockets.at(-1).onclose(); const before = sockets.length, from = clock.now(); while (sockets.length === before) clock.pass(500); tries.push(clock.now() - from); }
  expect(tries).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000]);
  expect(states).toEqual([{ at: "offline" }]);
  sockets.at(-1).onclose();
  const n = sockets.length;
  link.wake();
  expect(sockets).toHaveLength(n + 1);
  expect(link.state()).toEqual({ at: "connecting" });
});

test("a socket that never opens does not hold it up for ever", () => {
  const { clock, sockets, link } = standIn();
  clock.pass(12_000);
  expect(link.state()).toEqual({ at: "offline" });
  expect(sockets.every((s) => s.closed)).toBe(true);
});

test("waiting until it is allowed; asleep meanwhile, it comes back with the same key and code", async () => {
  const { link, sockets, clock } = standIn({ ...ONE, code: CODE });
  sockets[0].onopen(); sockets[0].greet("waiting");
  expect(sockets[0].heard()).toEqual([{ t: "ready" }]);
  expect(link.state()).toEqual({ at: "waiting" });
  expect((await failure(link.ask("state"))).why).toBe("offline");
  sockets[0].onclose(); clock.pass(1_000);
  sockets[1].onopen(); sockets[1].greet("waiting"); sockets[1].heard();
  expect(sockets[1].hello.code).toBe(CODE);
  sockets[1].tell({ t: "allowed" });
  expect(link.state()).toEqual({ at: "ready" });
  sockets[1].onclose(); clock.pass(2_000);
  sockets[2].onopen(); sockets[2].greet();
  expect(sockets[2].hello.code).toBeUndefined();
});

test("refused says why, and is not tried again", () => {
  for (const [more, act, why] of [
    [{ code: CODE }, (s) => s.greet("refused"), "code"],
    [{ code: CODE }, (s) => { s.greet("waiting"); s.tell({ t: "refused" }); }, "denied"],
    [{}, (s) => s.greet("refused"), "removed"],
    [{}, (s) => { s.greet(); s.tell({ t: "refused" }); }, "removed"],
  ]) {
    const { clock, sockets, link } = standIn({ ...ONE, ...more });
    sockets[0].onopen(); act(sockets[0]);
    expect(link.state()).toEqual({ at: "refused", why });
    link.wake(); clock.pass(100_000);
    expect(sockets).toHaveLength(1);
    expect(clock.pending()).toBe(0);
  }
});

test("another version says which side is behind, and may be tried again", () => {
  for (const [v, update] of [[2, "phone"], [0, "mac"]]) {
    const { sockets, link } = standIn(ONE);
    sockets[0].onopen(); sockets[0].greet("version", v);
    expect(link.state()).toEqual({ at: "version", update });
    link.wake();
    expect(sockets).toHaveLength(2);
  }
});

test("answers go to what was asked; the Mac's own sentence is the error", async () => {
  const { link, ready, news } = standIn(ONE), s = ready();
  const one = link.ask("older", "m1"), two = failure(link.ask("send", "m1", "hi"));
  expect(s.heard()).toEqual([{ t: "ask", id: 1, call: "older", args: ["m1"] }, { t: "ask", id: 2, call: "send", args: ["m1", "hi"] }]);
  s.tell({ t: "answer", id: 2, error: "This mate is not on your Mac any more." });
  s.tell({ t: "answer", id: 1, value: true });
  s.tell({ t: "answer", id: 9, value: true });
  s.tell({ t: "news", news: { kind: "cleared", mateId: "m1" } });
  expect(await one).toBe(true);
  expect(await two).toMatchObject({ why: "said", message: "This mate is not on your Mac any more." });
  expect(news).toEqual([{ kind: "cleared", mateId: "m1" }]);
});

test("a lost connection fails what was asked, and nothing is sent a second time", async () => {
  const { link, ready, clock, sockets } = standIn(ONE), s = ready();
  const sent = failure(link.ask("send", "m1", "hi")), read = failure(link.ask("chat", "m1"));
  s.onclose();
  expect(await sent).toMatchObject({ why: "lost", message: expect.stringContaining("Check whether your message arrived") });
  expect(await read).toMatchObject({ why: "lost" });
  clock.pass(1_000);
  sockets[1].onopen(); sockets[1].greet();
  expect(sockets[1].heard()).toEqual([{ t: "ready" }]);
  expect((await failure(link.ask("send", "m1", "x".repeat(8_000_000)))).message).toBe("That is too long to send.");
});

test("no answer in time fails too, and a late one is nobody's", async () => {
  const { link, ready, clock } = standIn(ONE), s = ready(), sent = failure(link.ask("send", "m1", "hi"));
  clock.pass(20_000);
  expect(await sent).toMatchObject({ why: "slow" });
  s.tell({ t: "answer", id: 1, value: null });
  expect(link.state()).toEqual({ at: "ready" });
});

test("it says it is there, and takes a silent Mac for gone", () => {
  const { link, ready, clock, sockets } = standIn(ONE), s = ready();
  clock.pass(PING_MS);
  expect(s.heard()).toEqual([{ t: "ping" }]);
  s.tell({ t: "pong" });
  clock.pass(PATIENCE_MS - 1);
  expect(link.state()).toEqual({ at: "ready" });
  clock.pass(1);
  expect(link.state()).toEqual({ at: "connecting" });
  // A connection that was good is made again at once.
  expect(sockets).toHaveLength(2);
});

test("woken, a dead connection is found out in seconds; a live one stays", () => {
  const { link, ready, clock } = standIn(ONE), s = ready();
  link.wake(); s.tell({ t: "pong" }); clock.pass(4_000);
  expect(link.state()).toEqual({ at: "ready" });
  link.wake(); clock.pass(4_000);
  expect(link.state()).toEqual({ at: "connecting" });
  expect(s.closed).toBe(true);
});

test("put away, it hangs up once it has its answers, and stays away until woken", async () => {
  const { link, ready, clock, sockets } = standIn(ONE), s = ready(), sent = link.ask("send", "m1", "hi");
  link.rest();
  expect(s.closed).toBe(false);
  s.tell({ t: "answer", id: 1, value: null });
  await sent;
  expect(s.closed).toBe(true);
  clock.pass(600_000);
  expect(sockets).toHaveLength(1);
  link.wake();
  expect(sockets).toHaveLength(2);
});

test("a repeated frame ends the connection", () => {
  const { link, ready } = standIn(ONE), s = ready(), frame = buffer(s.channel.write(encode({ t: "pong" })));
  s.onmessage({ data: frame });
  expect(link.state()).toEqual({ at: "ready" });
  s.onmessage({ data: frame });
  expect(link.state()).toEqual({ at: "connecting" });
});

// ---- the Mac's real server ----

const open = [];
afterEach(async () => { for (const end of open.splice(0).reverse()) await end(); });
async function real() { const mac = await startMac(); open.push(() => mac.stop()); return mac; }
function phoneOf(invite) {
  const at = readInvite(invite), news = [];
  const link = macLink({ ...at, key: fromBase64Url(at.key), own: P.keyPair(), name: "Ada's iPhone", primitives: P, socket(url) { const s = new WebSocket(url); s.binaryType = "arraybuffer"; return s; }, onState() {}, onNews: (n) => news.push(n) });
  open.push(() => link.close());
  return { link, news, at: (state) => until(() => link.state().at === state, state) };
}

test("the real Mac: allowed, asks, hears, is remembered, and is removed", async () => {
  const mac = await real(), p = phoneOf(await mac.invite());
  await p.at("waiting");
  await mac.allow();
  await p.at("ready");
  expect((await p.link.ask("state")).mates.map((m) => m.id)).toEqual(["mila", "june"]);
  expect((await p.link.ask("chat", "mila")).map((i) => i.id)).toEqual(["i1", "i2", "i4"]);
  await p.link.ask("send", "mila", "Hello ü");
  expect(mac.did).toContainEqual(["send", "mila", "Hello ü"]);
  await until(() => p.news.some((n) => n.kind === "item" && n.item.text === "Hello ü"));
  await mac.again();
  await until(() => mac.link.get().phones[0].connected, "coming back");
  await p.at("ready");
  expect(await p.link.ask("older", "mila")).toBe(false);
  mac.link.remove(mac.link.get().phones[0].id);
  await p.at("refused");
  expect(p.link.state()).toEqual({ at: "refused", why: "removed" });
});

test("the real Mac: a no, a used code, and a goodbye", async () => {
  const mac = await real(), url = await mac.invite(), p = phoneOf(url);
  await p.at("waiting");
  await mac.allow(false);
  await p.at("refused");
  expect(p.link.state().why).toBe("denied");
  const late = phoneOf(url);
  await late.at("refused");
  expect(late.link.state().why).toBe("code");
  const q = phoneOf(await mac.invite());
  await mac.allow();
  await q.at("ready");
  await q.link.ask("leave").catch(() => {});
  await until(() => !mac.link.get().phones.length);
});
