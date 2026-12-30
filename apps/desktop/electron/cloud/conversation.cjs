// One conversation, a mate's or an app builder's, read live through the web app the way the iPhone app reads it: the newest page and whatever is added to
// it, older pages when asked for. What the person sends goes through its line of the outbox (outbox.cjs): while the mate works it waits there and goes out
// as a turn of its own, and without an answer from the server it is sent again under the same id until there is one.

const crypto = require("node:crypto");
const { inMemory, keyOf } = require("./outbox.cjs");
const { pack, readBack, unpack } = require("./replies.cjs");
const { toItems, asksIn } = require("./transcript.cjs");

const PAGE = 50; // messages: a long run of a mate's work makes even these near a megabyte
const DRAW = 120; // a reply arrives a few letters at a time
const AGAIN = 30_000; // after an answer the client gives up on
const OPENING = 15_000;
const CATCH_UP = 3000; // for a look before sending
const SETTLE = 1200; // between a message being sent and its turn starting the mate looks idle for a moment
const RESEND = 2000, SLOWEST = 60_000; // a message without an answer, sent again: twice as long after each try
const ANSWER = 60_000; // the server may pick a model first
const FAR = 20, FORGET = 10 * 60_000; // pages read back at most, and how long they are kept

/**
 *   client     createFlueClient's, for this conversation
 *   rules      clients.cjs
 *   who        whose it is, in the words of a refusal: "mate"
 *   joins      a message sent while it works goes out at once, and is read at its next step; otherwise it waits here for its turn
 *   shape      { tidy, leadKey, step } for its items (transcript.cjs)
 *   doing      (messages, name) => what it is doing now
 *   showWork   () => whether its owner has the notes between steps shown
 *   jobs       { follow(approvalIds), get(approvalId) }: the tasks a mate gave agents outside Casuro. `get`: null when there is none, undefined while that is
 *              not known; `draw` is called when one changes
 *   blocked    () => why a message would be refused now, or null
 *   saved      { items } as last seen
 *   box        its line of the outbox. Without one nothing is kept: a message without an answer is given back to the person
 *   beforeSend () => a promise awaited each time before a message leaves; while it fails, none does
 *   leaves     () => { id } of this app where the mate may work on this Mac (hands.cjs), or null; called each time a message leaves
 *   on         { items(changed, all | null), state(), ended({ outcome, text }), read(), taken() }; `all` when something shown is gone, `read` each time it was read,
 *              `taken` when the server has a message, before it leaves the outbox
 */
function createConversation({ client, rules, who = "mate", joins = false, shape = {}, doing = rules.mateLiveStatus, showWork = () => false, jobs, blocked, saved = {}, box: kept, beforeSend = async () => {}, leaves = () => null, on, now = Date.now, settle = SETTLE, resend = RESEND, drawEvery = DRAW }) {
  let shown = new Map((saved.items || []).map((i) => [i.id, i]));
  let live = null, off = null, drawTimer = null, againTimer = null, closed = false, held = false, drawn = false;
  let older = { window: undefined, messages: [], next: undefined }, reading = null;
  let was = { going: false, sub: undefined }, since = null, trouble = null;
  const box = kept || inMemory();
  const flights = new Map(); // entry id -> { stop, again }: being sent at this moment; `stop` until it leaves, `again` when nobody waits for it any more
  const preparing = new Set(); // entry ids: they wait their turn, and what goes with them is still being made
  const sent = new Map(); // item id -> { item, sub, again }: taken in and not yet in the conversation
  let halted = false; // one that waited was refused: none goes by itself until the person sends something
  let boxTimer = null, tries = 0, dueAt = 0;
  const aliases = new Map(); // submission -> item id
  const openers = new Set(); // whoever waits for the first page

  const snapshot = () => live?.getSnapshot();
  const conversation = () => snapshot()?.conversation;
  const ready = () => Boolean(conversation()) || snapshot()?.phase === "absent";
  const messages = () => { const c = conversation(); return c ? (older.window === c.before ? [...older.messages, ...c.messages] : c.messages) : []; };
  const settlementOf = (sub) => conversation()?.settlements.find((s) => s.submissionId === sub);
  const newest = () => messages().findLast((m) => m.submissionId)?.submissionId;
  const onItsWay = () => [...flights.values()].some((f) => !f.again) || [...sent.values()].some((s) => !s.again && !settlementOf(s.sub));
  const busy = () => { const sub = newest(); return onItsWay() || Boolean(sub && !settlementOf(sub)); };
  const failed = () => { const s = conversation()?.settlements.at(-1); return Boolean(s && s.outcome !== "completed"); };

  const has = (id) => box.list().some((e) => e.id === id);
  /** Not known to have arrived, and not being sent now. */
  const open = () => box.list().filter((e) => !e.queued && !flights.has(e.id));
  const inLine = () => box.list().filter((e) => e.queued && !flights.has(e.id));
  const waits = () => halted || failed() || Boolean(blocked());
  /** What goes next: one without an answer first, then the first in line once the mate has finished. */
  function pump() {
    clearTimeout(boxTimer);
    if (closed || held || !live || flights.size) return;
    const [again] = open(), [next] = inLine();
    if (again) boxTimer = setTimeout(() => void go(again, { again: true }), Math.max(0, dueAt - Date.now()));
    else if (next && !preparing.has(next.id) && ready() && snapshot().phase !== "error" && !busy() && !waits()) boxTimer = setTimeout(() => void go(next).catch(() => {}), Math.max(settle, dueAt - Date.now()));
    boxTimer?.unref?.();
  }
  /** Something changed for the better: no waiting for the next try. */
  function hurry() { tries = dueAt = 0; pump(); }

  // ---- reading ----

  function start() {
    if (live || closed || held) return;
    live = client.observe({ live: "long-poll", limit: PAGE });
    off = live.subscribe(() => { drawTimer ??= setTimeout(read, drawn ? drawEvery : 0); });
    pump();
  }
  /** Asks again from the start: after the connection was lost, or for a conversation that did not exist yet. */
  function refresh() { if (live) live.refresh(); else start(); }
  /** The same, unless it is being followed already: starting over would lose the older pages. */
  function look() { const s = snapshot(); if (!s || s.phase === "absent" || s.phase === "error" || s.error) refresh(); }
  function nudge() { look(); hurry(); }

  /** What has come and is not shown yet is shown now. */
  function flush() { if (drawTimer) { clearTimeout(drawTimer); read(); } }
  /**
   * Nobody is signed in: nothing is read or sent, and what is shown and what waits to be sent stay. `false` lets it go on, with the next `nudge` or `opened`.
   */
  function hold(on) {
    if (on) flush();
    held = on;
    if (!on) return;
    for (const f of flights.values()) if (f.making) f.stop?.abort(); // without what goes with it, it goes back to the person
    off?.();
    live?.close();
    clearTimeout(drawTimer);
    clearTimeout(againTimer);
    live = off = drawTimer = againTimer = since = null;
    drawn = false;
    older = { window: undefined, messages: [], next: undefined };
    was = { going: false, sub: undefined };
    clearTimeout(boxTimer);
  }

  function read() {
    drawTimer = null;
    if (closed || !live) return;
    const { phase } = snapshot(), c = conversation();
    if (phase === "error") { againTimer ??= setTimeout(() => { againTimer = null; refresh(); }, AGAIN); againTimer.unref?.(); }
    // Nobody tells when a conversation begins to exist, and a message without an answer may be what began it. The tries come ever further apart; this does not.
    if (phase === "absent" && open().length) { againTimer ??= setTimeout(() => { againTimer = null; look(); }, resend); againTimer.unref?.(); }
    if (!ready()) return;
    if (c && older.window !== c.before) older = { window: c.before, messages: [], next: c.before };
    for (const e of box.list()) if (e.open) { const sub = seen(e); if (sub) arrived(e, sub, true); }
    for (const [id, s] of sent) if ((c?.messages.some((m) => m.submissionId === s.sub) || settlementOf(s.sub))) sent.delete(id);
    const first = !drawn;
    drawn = true;
    const sub = newest(), is = { busy: busy(), sub, going: Boolean(sub && !settlementOf(sub)) };
    if (!is.busy) since = null;
    else since ??= (!settlementOf(is.sub) && Date.parse(messages().find((m) => m.submissionId === is.sub)?.timestamp || "")) || now();
    draw();
    // Once for each turn that ended while this was watching.
    const over = !first && !is.busy && is.sub && (was.going || was.sub !== is.sub);
    was = is;
    pump();
    on.read?.();
    on.state();
    for (const go of openers) go();
    openers.clear();
    if (over) on.ended(last()); // last: whoever hears it may close this
  }
  /** The newest turn that has ended, or null. */
  const last = () => { const c = conversation(), s = c?.settlements.findLast((x) => x.submissionId === newest()); return s ? { outcome: s.outcome, at: Date.parse(s.timestamp || "") || 0, text: said(s.submissionId) } : null; };
  /** What the mate said last in a turn. */
  const said = (sub) => messages().findLast((m) => m.role === "assistant" && m.submissionId === sub)?.parts.findLast((p) => p.type === "text" && p.text?.trim())?.text.trim() || "";

  /** As last seen, until the server has said. */
  const jobOf = (id) => { const known = jobs.get(id); return known === undefined ? shown.get(`job:${id}`)?.job : known; };
  /** Tells the window what changed since it was last told. */
  function draw() {
    if (closed) return;
    const list = conversation() ? toItems(rules, messages(), conversation().settlements, { ...shape, showWork: showWork(), busy: busy(), aliases, ...(jobs ? { job: jobOf } : {}) }) : drawn ? [] : [...shown.values()].filter((i) => !i.queued && !i.sending && !sent.has(i.id));
    let end = list.at(-1)?.at || 0;
    const mine = (item) => { end = Math.max(item.at, end + 0.001); list.push({ ...item, at: end }); };
    const there = new Set(list.map((i) => i.id));
    for (const { item } of sent.values()) if (!there.has(item.id)) mine(item);
    const lined = new Set(inLine().map((e) => e.id)), out = box.list().filter((e) => !there.has(e.id) && !sent.has(e.id));
    for (const e of out) if (!lined.has(e.id)) mine({ ...itemOf(e), sending: true });
    for (const e of out) if (lined.has(e.id)) mine({ ...itemOf(e), queued: true });
    if (trouble) mine({ id: "trouble", at: 0, kind: "error", text: trouble });
    const items = readBack(list), next = new Map(items.map((i) => [i.id, i])), same = (a, b) => a && a.text === b.text && a.reply?.id === b.reply?.id && a.reply?.text === b.reply?.text && a.at === b.at && a.kind === b.kind && a.app === b.app && Boolean(a.queued) === Boolean(b.queued) && Boolean(a.sending) === Boolean(b.sending) && JSON.stringify(a.job) === JSON.stringify(b.job);
    const changed = items.filter((i) => !same(shown.get(i.id), i)), gone = [...shown.keys()].some((id) => !next.has(id));
    shown = next;
    if (gone || changed.length) on.items(changed, gone ? items : null);
    if (jobs && conversation()) jobs.follow(asksIn(messages()));
  }

  async function opened() {
    if (held) throw new Error("This chat could not be read yet. Sign in first.");
    start();
    if (!ready()) await new Promise((resolve, reject) => {
      const go = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => { openers.delete(go); reject(new Error("This chat could not be read yet. Check your connection.")); }, OPENING);
      openers.add(go);
    });
    flush();
  }

  /** Read, and nothing was ever said in it, but for the message `but`. */
  const empty = (but) => { const c = conversation(); return ready() && !c?.messages.length && typeof c?.before !== "string" && !sent.size && !box.list().some((e) => e.id !== but); };
  /**
   * The same, asked of the server: a chat it lost stays in sight here until the next read finds out. Without an answer, as far as is known.
   * What is on its way or waits here was said too.
   */
  async function nothingSaid(but) {
    if (sent.size || box.list().some((e) => e.id !== but)) return false;
    let gone = false;
    try {
      const { messages: some, before } = await client.history({ limit: 1, signal: AbortSignal.timeout(CATCH_UP) });
      gone = !some.length && typeof before !== "string";
    } catch (e) {
      if (e?.status !== 404) return empty(but);
      gone = true;
    }
    if (gone && !empty(but)) await reread();
    return gone;
  }
  /** Reads it anew and waits for that, but not for long. */
  function reread() {
    refresh();
    if (!live) return;
    return new Promise((resolve) => {
      const end = () => { clearTimeout(timer); stop(); resolve(); }, timer = setTimeout(end, CATCH_UP);
      const stop = live.subscribe(() => { const { phase, error } = snapshot(); if (error || !["loading", "connecting"].includes(phase)) end(); });
    });
  }

  /** Whether more came before what is loaded now. */
  async function loadOlder() {
    await opened();
    reading ??= (async () => {
      const from = older.window, cursor = older.next;
      if (typeof cursor !== "string") return false;
      const page = await client.historyBefore(cursor, { limit: PAGE });
      if (older.window !== from || older.next !== cursor) return true; // the conversation was read anew meanwhile
      older = { window: from, messages: [...page.messages, ...older.messages], next: page.before };
      draw();
      return typeof page.before === "string";
    })().finally(() => { reading = null; });
    return reading;
  }

  // Read back for whoever has to know all of it, beside what is shown.
  let far = null, farTimer = null, reaching = Promise.resolve();
  async function reach(since) {
    await opened();
    const window = conversation()?.before;
    if (!far || far.window !== window) far = { window, messages: [], next: window };
    if (older.window === window && older.messages.length > far.messages.length) far = older;
    const covered = () => Date.parse([...far.messages, ...messages()][0]?.timestamp || "") <= since;
    for (let n = 0; n < FAR && typeof far.next === "string" && !(since !== null && covered()); n++) {
      let page; try { page = await client.historyBefore(far.next, { limit: PAGE }); } catch { break; }
      far = { window, messages: [...page.messages, ...far.messages], next: page.before };
    }
    clearTimeout(farTimer);
    farTimer = setTimeout(() => { far = null; }, FORGET);
    farTimer.unref?.();
    const c = conversation(), same = c?.before === window, list = c ? [...(same ? far.messages : []), ...c.messages] : [];
    // Only what was answered: the notes a mate makes between its steps are not what it said.
    const items = readBack(toItems(rules, list, c?.settlements || [], { ...shape, showWork: false, busy: busy(), aliases }));
    return { items, all: same ? typeof far.next !== "string" || (since !== null && covered()) : !c };
  }

  // ---- sending ----

  const itemOf = (e) => ({ id: e.id, at: e.at, kind: "user", text: e.text });
  const wordsOf = (m) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
  /**
   * The submission a message of the outbox became, when the conversation has it. The server names it by the message's id; for one it named
   * otherwise, the same words, said since it left here, are taken for it.
   */
  function seen(e) {
    const list = messages(), key = box.submission(e.id);
    if (key && (settlementOf(key) || list.some((m) => m.submissionId === key))) return key;
    const from = e.after ? list.findLastIndex((m) => m.submissionId === e.after) + 1 : 0;
    return list.slice(from).find((m) => m.role === "user" && m.submissionId && !m.submissionId.startsWith("sub_ik_") && !aliases.has(m.submissionId) && wordsOf(m) === e.text)?.submissionId;
  }
  /** The server has it. */
  function arrived(e, sub, again) {
    if (!has(e.id)) return; // the conversation had it before the answer came
    if (!closed) on.taken?.();
    if (sub) { sent.set(e.id, { item: itemOf(e), sub, again }); aliases.set(sub, e.id); }
    tries = dueAt = 0;
    try { box.drop(e.id); } catch (err) { console.error(`[mates] a sent message could not be taken out of the outbox: ${err.message}`); } // sent again, and known there
  }

  const LATER = Symbol("not known to have arrived");
  const refused = (words) => Object.assign(new Error(words), { refused: true });
  const conflict = (e) => (e?.status === 409 && (e.body?.error?.type === "submission_conflict") ? e.body.error.meta?.submissionId || true : null);
  /** The server's own no. Anything else, as from a network or a server in trouble, says nothing about whether it has the message. */
  const isNo = (e) => e?.status >= 400 && e.status < 500 && ![408, 425, 429].includes(e.status);

  /**
   * Sends one message of the outbox. The same key each time, so it can never be taken twice, and a refusal counts only while it cannot have left before.
   * `whole`: a promise of all that is sent, where that takes a moment; the message shows meanwhile, and the mate as at work. Rejects when the message is the
   * person's again, and resolves when it is taken or stays in the outbox. `again`: nobody waits for it.
   */
  async function go(e, { whole, again = false } = {}) {
    const queued = Boolean(e.queued), f = { stop: again ? null : new AbortController(), again, making: Boolean(whole) };
    flights.set(e.id, f);
    if (!again) { trouble = null; since ??= now(); }
    start();
    draw();
    on.state();
    const unlessStopped = (promise) => (f.stop ? Promise.race([promise, new Promise((_, no) => f.stop.signal.addEventListener("abort", () => no(closed ? LATER : refused("Stopped. Your message was not sent.")), { once: true }))]) : promise);
    let end = null;
    try {
      if (whole) { e = { ...e, text: await unlessStopped(whole.catch(() => { throw refused(refusal()); })) }; f.making = false; }
      arrived(e, await post(e, f, unlessStopped, (next) => { e = next; }), again);
    } catch (err) { end = err; }
    flights.delete(e.id);
    let words = null;
    if (end && has(e.id)) {
      if (end !== LATER && !end.refused) { console.error(`[mates] a message could not be sent: ${end.message}`); end = LATER; }
      if (end === LATER) { tries++; dueAt = Date.now() + Math.min(resend * 2 ** (tries - 1), SLOWEST); }
      else {
        words = end.message;
        try { if (queued) box.put({ id: e.id, at: e.at, text: e.text, ...marks(e), queued: true }); else box.drop(e.id); } catch {}
        // Nobody is waiting for this one, so what went wrong is said in the chat.
        if (queued) { halted = true; if (!f.stop?.signal.aborted) trouble = words; }
      }
    }
    if (!closed) {
      if (!busy()) since = null;
      if (!end && drawn && live) read(); else { draw(); pump(); }
      if (!held && (!end || end === LATER)) look(); // the first message makes the conversation, and one without an answer may have
      on.state();
    }
    if (words) throw new Error(words);
  }
  const marks = (e) => (e.unprompted ? { unprompted: true } : {});
  /** Resolves with the submission it became. A line that drops for a moment is tried once more at once. */
  async function post(e, f, unlessStopped, becomes) {
    const first = !e.open;
    for (let n = 0; ; n++) {
      try { await unlessStopped(Promise.resolve(beforeSend())); } catch (err) { throw err?.refused ? err : LATER; }
      if (closed || held) throw LATER;
      if (!e.open) {
        e = { id: e.id, at: e.at, text: e.text, ...marks(e), open: true, ...(newest() ? { after: newest() } : {}) };
        try { box.put(e); } catch { throw refused("Your message could not be kept on this Mac, so it was not sent. Check its free space and try again."); }
        becomes(e);
      }
      f.stop = null;
      const mac = leaves();
      try { return (await client.send({ message: { kind: "user", body: e.text, ...(mac ? { mac } : {}), ...marks(e) }, idempotencyKey: keyOf(e.id), signal: AbortSignal.timeout(ANSWER) })).submissionId; } catch (err) {
        const known = conflict(err);
        if (known) return known === true ? box.submission(e.id) : known;
        if (first && !n && (isNo(err) || (!kept && err?.status))) throw refused(refusal(err));
        if (err?.status || n) throw kept ? LATER : refused(refusal(err));
      }
    }
  }
  /** A line that drops for a moment is tried once more; an answer from the server is an answer. */
  const attempt = (call) => call().catch((e) => { if (e?.status) throw e; return call(); });
  function refusal(e) {
    if (e?.status === 402) return `${typeof e.body?.error === "string" ? e.body.error.replace(/\.$/, "") : "Out of credits"}. Your message was not sent.`;
    if (e?.status === 401 || e?.status === 403) return `The server no longer lets you write to this ${who}. Sign out and in again.`;
    return "Your message could not be sent. Check your connection and try again.";
  }

  return {
    start, flush, hold, nudge, opened, loadOlder, busy, draw, last,
    items: () => [...shown.values()],
    since: () => since,
    doing: (name) => (busy() ? doing(messages(), name).replace(/…$/, "") : null),
    /** The newest turn was not started from here, and has used the mate's browser: that is the one it has on the server. */
    elsewhere() { const sub = newest(); return !aliases.has(sub) && messages().some((m) => m.submissionId === sub && m.parts.some((p) => p.type === "dynamic-tool" && p.toolName.startsWith("browser_"))); },
    /** Something is not known to have arrived. */
    waiting: () => box.list().length > 0,
    /** What may be spent changed. */
    toldQueue() { if (blocked()) pump(); else hurry(); },
    /** From when on it is whole: the start of what is loaded, or null when that is all there ever was. */
    from() {
      const c = conversation();
      if (!c) return drawn ? null : [...shown.values()][0]?.at ?? now();
      return typeof older.next === "string" ? Date.parse(messages()[0]?.timestamp || "") || now() : null;
    },
    /** The chat back to its beginning, or to `since`, as far as it can be read: { items, all }; `all` false when there is more before them. */
    whole(since = null) { const go = reaching.then(() => reach(since)); reaching = go.catch(() => {}); return go; },
    messages, settlements: () => conversation()?.settlements || [],
    /** Whether it has been read since it was opened. */
    read: () => drawn,
    empty,
    /** What went wrong with no one waiting for it, said in the chat until something is sent. */
    fail(text) { trouble = text; draw(); },
    /**
     * `id`: the same for a message that may be tried again later, so that it can never be taken twice. `replyTo`: the item it answers, or `reply`, its
     * { kind, text } when it is not one of this chat. `unprompted`: a mate sends it, in a turn its owner did not start. `background`: what was said while the mate was elsewhere (replies.cjs),
     * or (empty, signal) => a promise of that, asked once it is known whether anything was ever said here; `signal`: it is not wanted any more.
     */
    async send(text, id = `${now()}-${crypto.randomBytes(4).toString("hex")}`, { replyTo, reply, background, unprompted } = {}) {
      const typed = rules.typedTurn(text).trim();
      if (!typed) return;
      if (replyTo) {
        const to = shown.get(replyTo);
        if (to?.kind !== "user" && to?.kind !== "mate") throw new Error("The message you reply to is not in this chat any more. Your message was not sent.");
        reply = to;
      }
      const words = pack(typed, { reply }), same = (e) => { const a = unpack(e.text), b = unpack(words); return a.text === b.text && a.reply?.kind === b.reply?.kind && a.reply?.text === b.reply?.text; };
      // Send pressed again on one that is not known to have arrived: that one goes, and not another.
      if (box.list().some((e) => e.id === id || (!e.queued && (flights.get(e.id)?.again ?? true) && same(e)))) return hurry();
      const why = blocked();
      if (why) throw new Error(`${why.replace(/\.$/, "")}. Your message was not sent.`);
      // Until the conversation is read nobody knows whether the mate is at work, or what it knows.
      if (!ready()) await opened();
      const direct = joins || (!busy() && !flights.size && !open().length && (waits() || !inLine().length)), entry = { id, at: now(), text: words, ...marks({ unprompted }), ...(direct ? {} : { queued: true }) };
      if (typeof background !== "function" && background) entry.text = pack(typed, { reply, background });
      try { box.put(entry); } catch { throw new Error("Your message could not be kept on this Mac, so it was not sent. Check its free space and try again."); }
      const making = (signal) => (typeof background === "function" ? (async () => pack(typed, { reply, background: await background(await nothingSaid(id), signal) }))() : null);
      if (direct) {
        halted = false;
        const stop = new AbortController(), whole = making(stop.signal);
        const sending = go(entry, { whole });
        flights.get(id)?.stop?.signal.addEventListener("abort", () => stop.abort(), { once: true });
        return void (await sending);
      }
      preparing.add(id);
      draw();
      try { const text = await making(new AbortController().signal); if (text && has(id)) box.put({ ...entry, text }); } catch (e) { box.drop(id); draw(); throw e; } finally { preparing.delete(id); pump(); }
    },
    async stop() {
      const here = [...flights.values()].filter((f) => f.stop);
      if (here.length) return here.forEach((f) => f.stop.abort()); // it has not gone out
      try { await attempt(() => client.abort()); } catch { throw new Error(`The ${who} could not be stopped. Check your connection and try again.`); } finally { nudge(); }
    },
    close() {
      closed = true;
      for (const f of flights.values()) f.stop?.abort();
      clearTimeout(boxTimer);
      clearTimeout(farTimer);
      off?.();
      live?.close();
      clearTimeout(drawTimer);
      clearTimeout(againTimer);
    },
  };
}

module.exports = { createConversation };
