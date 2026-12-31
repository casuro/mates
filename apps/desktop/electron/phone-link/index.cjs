// iPhones that talk to this Mac by themselves, with no server and no account between them (apps/web/src/lib/phone-link). Off until the person turns it
// on in Settings > iPhone, and while it is off nothing listens. A phone is let in by the code on this Mac's screen and a yes in its window, and is
// known by its key from then on. No Electron in this folder, and everything it touches is handed in, so tests run it.
//
//   file      where it is kept (kept.cjs)
//   secrets   { available(), encrypt(text), decrypt(kept) }
//   name      () => what this Mac is called
//   hosts     () => where it can be found (hosts.cjs)
//   state     () => the window's `State`, now
//   handlers  () => backends.cjs's, by channel
//   filesOf   (mate id) => its own folder on this Mac, or null; left out, no phone may send photos
//   chatOf    (mate) => what is known of its chat, asking nobody: only for the last thing said
//   viewed    (mate ids) => the chats in front of somebody on a phone
//   seen      (mate id) => whether its chat is in front of the person on this Mac
//   changed   () => `get()` has something new
//   parts     parts.cjs, made by `bun run build`; read when first needed

const { randomBytes, randomUUID, createHash, timingSafeEqual } = require("node:crypto");
const { createCalls } = require("./calls.cjs");
const { createKept } = require("./kept.cjs");
const { createLine } = require("./line.cjs");
const { createPush } = require("./push.cjs");
const { createTray } = require("./photos.cjs");
const { isHere, itemOf, saidIn, stateOf } = require("./trim.cjs");

const NEWS = 60, STATE = 200; // what happens in a busy turn is told together
const BURST = 60, PER_SECOND = 20, AT_ONCE = 20;
const LATE = 60_000; // what ended longer ago than this ended while the Mac was asleep
const ALIVE = 5000;
const digest = (text) => createHash("sha256").update(String(text)).digest();

function createPhoneLink({ file, secrets, name, hosts, state, handlers, filesOf, photosFor, chatOf = () => [], viewed = () => {}, seen = () => false, changed = () => {}, told, parts, fetch, host, limits, page, alive = ALIVE, codeMs, receiptsAfter, now = Date.now }) {
  const rules = () => (parts ??= require("./parts.cjs"));
  let kept = null, line = null, answer = null;
  const live = new Map(); // a phone's id -> its connection
  const last = new Map(); // mate id -> the last thing said, or null
  let code = null; // { digest, ends }
  let asking = null; // { id, phone, name, conn, timer }
  let here = null, latest = null; // the ids of the mates that are there for a phone, and the state as last told
  let problem = null, closed = false, going = Promise.resolve();
  const push = createPush({ fetch, receiptsAfter, dead: (token) => { for (const p of store().phones()) if (p.token === token) store().change(p.id, { token: undefined, words: undefined }); } });

  const store = () => (kept ??= createKept({ file, secrets, keyPair: () => rules().primitives.keyPair() }));
  const isOn = () => { try { return store().on(); } catch { return false; } };

  // ---- the code on the screen ----

  /** Every one is looked at the same way and for as long, right or wrong. */
  const isCode = (said) => { const same = timingSafeEqual(digest(said ?? ""), code?.digest ?? digest(randomUUID())); return Boolean(same && said && code && now() < code.ends); };
  /** A new one in place of the one before: { url, ends }, or null while somebody waits for a yes. */
  async function showCode() {
    await going;
    if (!isOn() || !line?.port()) throw new Error(problem ?? "Turn this on first.");
    if (asking) return null;
    const { CODE_MS, inviteUrl } = rules(), at = hosts();
    if (!at.length) throw new Error("This Mac is not on a network. Connect it to Wi-Fi first.");
    const text = randomBytes(24).toString("base64url");
    code = { digest: digest(text), ends: now() + (codeMs ?? CODE_MS) };
    return { url: inviteUrl({ name: name(), hosts: at, port: line.port(), key: store().key(), code: text }), ends: code.ends };
  }
  const hideCode = () => { code = null; };

  // ---- who is let in ----

  const greet = ({ code: said }, phone) => (store().phone(phone) ? "ok" : asking?.phone === phone || (!asking && isCode(said)) ? "waiting" : "refused");
  /** It is there now, and not a recording of it: only here does anything happen. */
  function ready(conn) {
    if (store().phone(conn.phone)) return join(conn);
    if (asking?.phone === conn.phone) { const { conn: old } = asking; asking.conn = conn; old?.drop(); return; } // it was put to sleep while its owner walked to the Mac
    if (asking || !isCode(conn.hello.code)) return conn.end({ t: "refused" });
    code = null; // used
    asking = { id: randomUUID(), phone: conn.phone, name: conn.hello.name, conn, timer: setTimeout(() => settle(false), codeMs ?? rules().CODE_MS) };
    asking.timer.unref?.();
    changed();
  }
  function settle(yes) {
    if (!asking) return;
    const { phone, name: its, conn, timer } = asking;
    if (yes) store().add({ id: phone, name: its, addedAt: now(), seenAt: now() }); // or it throws, and is still asked
    clearTimeout(timer);
    asking = null;
    if (!yes) conn?.end({ t: "refused" }); else if (conn && !conn.over) join(conn);
    changed();
  }
  /** Not worth more than a try: when it was last here, and on which port. */
  function note(id, patch) { try { store().change(id, patch); } catch (e) { console.error(`[phone] when it was last here could not be kept: ${e.code ?? e.name}`); } }
  function join(conn) {
    const { phone, hello } = conn, old = live.get(phone);
    live.set(phone, conn);
    old?.drop();
    Object.assign(conn, { photos: createTray(rules().MAX_PHOTOS ?? 0, photosFor), begins: new Map(), view: null, told: "", left: BURST, filled: now(), open: 0 });
    conn.letIn();
    if (conn.greeted === "waiting") conn.write({ t: "allowed" });
    note(phone, { seenAt: now(), name: hello.name, port: line.port() });
    changed();
  }
  function gone(conn) {
    conn.photos?.clear();
    if (asking?.conn === conn) { asking.conn = null; return; } // it may come back while the person is asked
    if (live.get(conn.phone) !== conn) return;
    live.delete(conn.phone);
    note(conn.phone, { seenAt: now() });
    look();
    if (!closed) changed();
  }
  function remove(id) {
    const conn = live.get(id);
    store().remove(id);
    conn?.end({ t: "refused" });
    changed();
  }

  // ---- what a phone asks ----

  function heard(conn, message) {
    if (!Number.isSafeInteger(message.id) || typeof message.call !== "string") return conn.drop();
    conn.left = Math.min(BURST, conn.left + (Math.max(0, now() - conn.filled) / 1000) * PER_SECOND);
    conn.filled = now();
    if (--conn.left < 0) return conn.drop();
    if (conn.open >= AT_ONCE) return conn.write({ t: "answer", id: message.id, error: "Your Mac is still busy with the last things you asked. Try again in a moment." });
    conn.open++;
    answer ??= createCalls({
      parts: rules(), filesOf, state, page, told, flush, handlers: new Proxy({}, { get: (_none, channel) => handlers()[channel] }),
      stateFor: (c) => { take(state()); const value = stateNow(); c.told = JSON.stringify(value); return value; },
      inView: (c, id) => { c.view = id; look(); }, news: (c, news) => c.write({ t: "news", news }),
      notify(c, token, words) {
        if (token) for (const p of store().phones()) if (p.token === token && p.id !== c.phone) store().change(p.id, { token: undefined, words: undefined }); // the same phone, added anew
        const { token: had, words: wanted } = store().phone(c.phone) ?? {};
        if ((had ?? null) !== token || Boolean(wanted) !== words) store().change(c.phone, { token: token ?? undefined, words: token ? words : undefined });
      },
      leave: (c) => { store().remove(c.phone); setImmediate(() => { c.end(); changed(); }); },
    });
    void answer(conn, message).catch(() => conn.drop()).finally(() => { conn.open--; });
  }

  // ---- what a phone is told ----

  let shown = "";
  /** The chats in front of somebody on a phone, where that changed. */
  function look() { const ids = [...new Set([...live.values()].map((c) => c.view).filter(Boolean))], next = ids.join(" "); if (next !== shown) { shown = next; viewed(ids); } }
  const lastOf = (mate) => {
    if (!last.has(mate.id)) { let found = null; try { for (const i of chatOf(mate)) { const it = saidIn(i); if (it && it.at >= (found?.at ?? 0)) found = it; } } catch { /* a chat that cannot be opened has none */ } last.set(mate.id, found); }
    return last.get(mate.id);
  };
  function take(next) {
    latest = next;
    here = new Map(next.mates.filter(isHere).map((m) => [m.id, m]));
    for (const id of last.keys()) if (!here.has(id)) last.delete(id);
  }
  const stateNow = () => stateOf(latest, name(), (id) => lastOf(here.get(id)), Boolean(filesOf));

  const waiting = new Map(); // what is told next, in order: the newest of each item
  let newsTimer = null, stateTimer = null;
  const all = (news) => { for (const conn of [...live.values()]) try { conn.write({ t: "news", news }); } catch (e) { console.error(`[phone] news could not be told: ${e.name}`); } };
  function flush() {
    clearTimeout(newsTimer); newsTimer = null;
    const list = [...waiting.values()];
    waiting.clear();
    list.forEach(all);
  }
  const tell = (key, news) => { waiting.set(key, news); newsTimer ??= setTimeout(flush, NEWS); };
  function tellState() {
    stateTimer = null;
    if (!live.size || !latest) return;
    const value = stateNow(), text = JSON.stringify(value);
    for (const conn of [...live.values()]) if (conn.told !== text) { conn.told = text; try { conn.write({ t: "news", news: { kind: "state", state: value } }); } catch (e) { console.error(`[phone] the state could not be told: ${e.name}`); } }
  }
  const stateSoon = () => { if (live.size) stateTimer ??= setTimeout(tellState, STATE); };

  function hearNews(channel, id, item) {
    if (!here?.has(id)) return;
    if (channel === "on:cleared") {
      if (last.has(id)) last.set(id, null);
      for (const conn of live.values()) conn.begins.delete(id);
      if (!live.size) return;
      for (const key of [...waiting.keys()]) if (key.startsWith(`${id} `)) waiting.delete(key);
      tell(`${id} `, { kind: "cleared", mateId: id });
      return stateSoon();
    }
    const said = saidIn(item);
    if (said && last.has(id) && said.at >= (last.get(id)?.at ?? 0)) { last.set(id, said); stateSoon(); }
    const its = live.size ? itemOf(item) : null;
    if (its) tell(`${id} ${its.id}`, { kind: "item", mateId: id, item: its });
  }

  // ---- on and off ----

  async function listen() {
    if (closed || !isOn() || line?.port()) return;
    line ??= createLine({ parts: rules(), own: () => store().own(), greet, name, ready, heard, gone, host, limits, now, changed });
    try {
      const port = await line.start([...store().phones().sort((a, b) => b.seenAt - a.seenAt).map((p) => p.port), store().port()].filter(Boolean)); // where its phones look for it
      problem = null;
      if (closed || !isOn()) return line.stop();
      if (store().port() !== port) store().save({ port });
      take(state());
    } catch (e) { line.stop(); problem = "Your Mac did not let Mates listen for your iPhone. Turn this off and on again."; console.error(`[phone] it cannot listen: ${e.code ?? e.name}`); }
  }
  function silence() {
    code = null;
    if (asking) settle(false);
    line?.stop();
    clearTimeout(newsTimer); clearTimeout(stateTimer);
    newsTimer = stateTimer = null;
    waiting.clear(); last.clear();
    here = latest = null;
    problem = null;
  }
  const inTurn = (act) => { const turn = going.then(act); going = turn.catch(() => {}); return turn; };
  const start = () => inTurn(async () => { await listen(); if (isOn()) changed(); });

  return {
    start, showCode, hideCode, remove,
    /** `PhoneLink` in src/types.ts. */
    get() {
      let phones = []; try { phones = store().phones(); } catch { /* it cannot be opened now */ }
      return {
        can: store().available(), on: isOn(), problem, asking: asking && { id: asking.id, name: asking.name },
        // One that knows another port, which something else on this Mac has now, cannot find it.
        phones: phones.map(({ id, name: its, addedAt, seenAt, port }) => ({ id, name: its, addedAt, seenAt, connected: live.has(id), ...(line?.port() && port && port !== line.port() ? { lost: true } : {}) })),
      };
    },
    set: (on) => inTurn(async () => {
      if (typeof on !== "boolean") throw new Error("Choose on or off.");
      store().save({ on });
      if (on) await listen(); else silence();
      changed();
    }),
    /** The person's answer to `asking`, by its id: one that is over is none. */
    allow(id, yes) { if (asking && asking.id === id) settle(yes === true); },
    /** Everything the window is told, as it is told: only what happens in a chat is for a phone. Never throws: the window must not wait for it, nor fail. */
    hear(channel, ...args) { if (here && (channel === "on:item" || channel === "on:cleared")) try { hearNews(channel, ...args); } catch (e) { console.error(`[phone] ${channel}: ${e.name}`); } },
    /** The window's `State`, each time it is told. */
    look(next) { if (here) { take(next); stateSoon(); } },
    /** Whether a mate's chat is in front of somebody on a phone. */
    inView: (id) => [...live.values()].some((c) => c.view === id),
    /** What the person may want to know now, as notices.cjs has it, for the phones that are not connected. */
    async notice({ mateId, kind, body, at }) {
      const mate = here?.get(mateId);
      if (closed || !mate || !["done", "failed", "needs"].includes(kind) || (at && now() - at > LATE)) return;
      if (kind !== "needs" && (seen(mateId) || [...live.values()].some((c) => c.view === mateId))) return;
      const asleep = (await Promise.all(store().phones().filter((p) => p.token).map(async (p) => (live.has(p.id) && await live.get(p.id).answers(alive) ? null : p.id)))).filter(Boolean);
      const to = asleep.map((id) => store().phone(id)).filter((p) => p?.token); // removed meanwhile
      await push.send(to.map(({ token, words }) => ({ token, words })), { mateId, kind, name: mate.name, said: body });
    },
    /** The Mac was asleep: who is still there says so, and what stopped begins again. */
    woke() { line?.sweep(); if (code && now() >= code.ends) code = null; void start(); },
    async close() { closed = true; push.close(); silence(); await going; },
  };
}

module.exports = { createPhoneLink };
