// This Mac's part in what a mate of Mates Cloud does. A message sent from this app carries this app's `id`, and while the mate answers it, its
// browser and its files are the ones it has on this Mac: the server puts each step in a list (mates/macCalls), and here it is taken, done and
// answered. What this Mac does not take in time, or stops giving signs of life for, the server does on the mate's own computer there.
//
// A mate with a side on this Mac too (../pairs.cjs) has one browser and one folder, whichever side answers. One of the cloud alone gets its own the
// first time, under its own id (`guests` in ../store.cjs).
//
//   mutate   (function, args) => asks the server for a change (index.cjs), as `mates/macCalls` has them: take, beat, finish
//   mate     (id) => the mate as the server has it, or undefined
//   org      () => the organization that is open
//   busy     (id) => whether it is at work
//   notify   ({ mateId, title, body })
//   changed  (): there is something new to say in `State`
//   mac      this Mac, or left out, and then nothing is ever done here:
//              side(id) => the id of its side on this Mac, or null       host(id) => where its owner lets it run
//              files(sideId), remember(sideId, item)                     of that side
//              browser, page(id)                                         ../browser.cjs, and what a mate's shows now
//              guests, openFolder(dir)
//   beat, lost   how often a sign of life is sent, and after how long without one getting through this Mac counts as gone: sooner than the server does (15 s)

const crypto = require("node:crypto");
const { TOOLS } = require("../files.cjs");
const { sitesIn, withKnown, isSame } = require("../known.cjs");

const LONGEST = 200_000; // characters of an answer
const CUT = "\n[cut here: it is longer]";
const AGAIN = 500;

/** Its steps in the browser, in the words of browser.cjs: [tool, arguments] one after the other. */
const STEPS = {
  open: ({ url, why }) => [["open", { url, why }]],
  snapshot: ({ part }) => [["look", { part }]],
  click: ({ ref, why }) => [["click", { ref, why }]],
  // The server's tool puts its text in place of what is there.
  type: ({ ref, text, submit, why }) => [["type", { ref, text, replace: true, why }], ...(submit ? [["press", { ref, key: "Enter", why }]] : [])],
  press: ({ ref, key, why }) => [["press", { ref, key, why }]],
  scroll: ({ direction, ref }) => [["scroll", { to: direction, ref }]],
  wait: ({ ms }) => [["wait", { seconds: ms / 1000 }]],
  back: () => [["back", {}]],
  tabs: () => [["look", {}]],
  switch: () => [["look", {}]],
};

function createHands({ mutate, mate, org, busy, notify = () => {}, changed = () => {}, mac, beat = 5000, lost = 14_000 }) {
  const id = crypto.randomUUID();
  const open = new Map(); // call id -> the call, from when it is taken until it is answered
  const lines = new Map(); // mate id -> its last call: one at a time for each
  const works = new WeakMap(); // the signal of a call -> the call, for a question of the browser
  const needs = new Map(); // need id -> { need, settle(reply) }
  const here = new Set(); // mates whose browser on this Mac was the last they worked in
  let able = false; // the server has such a list

  const place = (mateId, isHere) => { if (here.has(mateId) === isHere) return; if (isHere) here.add(mateId); else here.delete(mateId); changed(); };

  // ---- one call ----

  function drop(call) {
    clearInterval(call.beating);
    clearTimeout(call.silence);
    open.delete(call.id);
  }
  /** Nothing more of it is done, and nothing is said of it. */
  function end(call) { drop(call); call.gone.abort(); }
  /** Over by the server's word, or for want of it: what comes next in this turn is likely done there. */
  function lose(call) { end(call); place(call.mateId, false); }
  /** The server has heard from this Mac at `at`. Without that again in time, the rest of the turn is done there. */
  function alive(call, at) {
    clearTimeout(call.silence);
    call.silence = setTimeout(() => lose(call), Math.max(0, at + lost - Date.now()));
  }
  async function sign(call) {
    const at = Date.now();
    try { if (await mutate("beat", { id: call.id }) === false) lose(call); else if (open.has(call.id)) alive(call, at); } catch { /* the next one, or none and it is over */ }
  }
  async function take(call) {
    const at = Date.now();
    let mine = false;
    try { mine = await mutate("take", { id: call.id, macId: id }) === true; } catch { /* whether it was taken is not known, so it is not done */ }
    if (call.gone.signal.aborted) return false;
    if (!mine) { lose(call); return false; }
    alive(call, at);
    call.beating = setInterval(() => void sign(call), beat);
    return true;
  }

  async function act({ mateId, op, args: given, gone: { signal } }) {
    const side = mac.side(mateId), args = JSON.parse(given);
    if (!side) mac.guests.save(mateId, { org: org() });
    if (Object.hasOwn(TOOLS, op)) {
      const [said] = TOOLS[op](side ? mac.files(side) : mac.guests.files(mateId), args);
      return said.type === "text" ? said.text : `${args.name} is a picture. It is in your folder on this Mac, and cannot be shown to you here.`;
    }
    if (!Object.hasOwn(STEPS, op)) throw new Error("This cannot be done on this Mac.");
    place(mateId, true);
    let said = "", done = 0;
    for (const [tool, input] of STEPS[op](args)) {
      try { said = (await mac.browser.call(side ?? mateId, tool, input, signal)).map((c) => c.text ?? "").join("\n"); }
      catch (e) { throw done ? new Error(`The text is in the box, but Enter was not pressed: ${e.message}`) : e; }
      done++;
    }
    return op === "tabs" || op === "switch" ? `There is one tab, this one.\n${said}` : said;
  }

  async function work(call) {
    let ok = true, result;
    try { result = await act(call); } catch (e) { ok = false; result = String(e?.message || e); }
    if (result.length > LONGEST) result = result.slice(0, LONGEST - CUT.length) + CUT;
    clearInterval(call.beating); // from here on only the answer counts
    call.answering = true;
    while (!call.gone.signal.aborted) {
      try { await mutate("finish", { id: call.id, ok, result }); return drop(call); } catch { await new Promise((r) => setTimeout(r, AGAIN)); }
    }
  }

  /** The list as the server has it now. */
  function heard(rows) {
    able = true;
    for (const call of [...open.values()]) { const row = rows.find((r) => r.id === call.id); if (call.answering || (row && row.status !== "ended")) continue; lose(call); if (row) void mutate("beat", { id: call.id }).catch(() => {}); } // told that it stopped, the server lets go of it
    for (const { id: callId, mateId, op, args, status } of rows) {
      if (status !== "waiting" || open.has(callId) || !mate(mateId)) continue;
      const call = { id: callId, mateId, op, args, gone: new AbortController() };
      open.set(callId, call);
      works.set(call.gone.signal, call);
      // Taken at once, also while it waits for the one before: the server does not wait long for that.
      const taken = take(call), turn = (lines.get(mateId) ?? Promise.resolve()).then(async () => { if (await taken && !call.gone.signal.aborted) await work(call); });
      lines.set(mateId, turn);
      void turn.finally(() => { if (lines.get(mateId) === turn) lines.delete(mateId); });
    }
  }

  // ---- what its owner is asked ----

  /** A question of the browser about a step it was given here, as engine.cjs asks it for a mate of this Mac. Null: that step is none of these. */
  function ask(signal, { kind, title, site, why, fields, always }) {
    const call = works.get(signal);
    if (!call) return null;
    if (signal.aborted) return Promise.resolve({ answer: "no" });
    return new Promise((resolve) => {
      const { mateId } = call, need = JSON.parse(JSON.stringify({ id: `mac:${crypto.randomUUID()}`, mateId, at: Date.now(), kind, title, site, why, fields, always: always || null }));
      const settle = (reply) => { if (!needs.delete(need.id)) return; signal.removeEventListener("abort", no); resolve(reply); changed(); }, no = () => settle({ answer: "no" });
      signal.addEventListener("abort", no);
      needs.set(need.id, { need, settle });
      notify({ mateId, kind: "needs", title: `${mate(mateId)?.name || "A mate"} needs you`, body: String(title).slice(0, 200) });
      changed();
    });
  }
  const waits = (mateId) => [...needs.values()].some(({ need }) => need.mateId === mateId);

  /** For a mate of the cloud alone, kept on this Mac. */
  const remember = (mateId, item) => { const { known } = mac.guests.read(mateId), next = withKnown(known, item); if (next !== known) mac.guests.save(mateId, { org: org(), known: next }); };

  /** Whether what is asked of it here may be done on this Mac. */
  const mayWork = (mateId) => Boolean(mac && able && mac.host(mateId) !== "cloud");

  function stop(mateId) { for (const call of [...open.values()]) if (!mateId || call.mateId === mateId) end(call); }
  /** It is removed. What it had here is put aside, as that of a mate of this Mac is. */
  function remove(mateId) {
    stop(mateId);
    here.delete(mateId);
    if (!mac?.guests.has(mateId)) return;
    void mac.browser.remove(mateId);
    mac.guests.remove(mateId);
  }

  return {
    id, heard, ask, stop, waits, remember, remove,
    /** A server from before there was such a list. */
    unable() { able = false; },
    /** A message to this mate leaves. What goes with it: this app, where the mate may work on this Mac. Where it may not, its browser is the one there from now on. */
    leaves(mateId) { if (mayWork(mateId)) return { id }; place(mateId, false); return null; },
    /** Sites its owner names in a message are ones they mean it to use. */
    named(mateId, text) {
      if (!mayWork(mateId)) return;
      const side = mac.side(mateId);
      for (const site of sitesIn(text)) if (side) mac.remember(side, { site }); else remember(mateId, { site });
    },
    needs: () => [...needs.values()].map((n) => n.need),
    answer(needId, reply) { needs.get(needId)?.settle({ answer: reply?.answer ?? (reply?.yes === true ? "yes" : "no"), text: String(reply?.text || "").trim() }); },
    /** What such a mate may do unasked is what its owner chose for it on the server; without that it asks. */
    known: (mateId) => (mac?.guests.has(mateId) ? mac.guests.read(mateId).known : []),
    forget(mateId, item) { if (mac?.guests.has(mateId)) mac.guests.save(mateId, { known: mac.guests.read(mateId).known.filter((k) => !isSame(k, item || {})) }); },
    approval: (mateId) => mate(mateId)?.approval ?? "ask",
    /** What of `Can` is other than for every mate of the cloud: its browser is on this Mac now, and what it has here of its own. */
    can: (mateId) => ({ ...(here.has(mateId) ? { browser: true, computer: false } : {}), ...(mac?.guests.has(mateId) ? { files: true, known: true } : {}) }),
    isHere: (mateId) => here.has(mateId),
    /** It is at work somewhere else now. */
    left: (mateId) => place(mateId, false),
    /** The line to the server dropped: a step may have come and gone meanwhile, and then the rest of the turn is done there. */
    dropped() { for (const mateId of [...here]) if (busy(mateId)) place(mateId, false); },
    /** Whether a mate is at work here, and not only waiting for its owner. */
    working: () => [...here].some((mateId) => busy(mateId) && !waits(mateId)),
    /** Nobody is signed in any more, or the app quits. */
    leave() { stop(); able = false; here.clear(); },
    /** The server's list of an organization's mates is there: what others had here goes with them. */
    only(mateIds, organizationId) { for (const g of mac?.guests.list() ?? []) if (g.org === organizationId && !mateIds.includes(g.id)) remove(g.id); },
    /** It has a side on this Mac from now on, which was just made (../pairs.cjs): the folder and what was allowed go there. */
    moveIn(mateId, sideId) {
      if (!mac.guests.has(mateId)) return;
      stop(mateId);
      void mac.browser.remove(mateId);
      mac.guests.moveIn(mateId, sideId);
    },
    // The window's calls, for a mate of the cloud alone; pairs.cjs has those of the others answered by this Mac.
    browser: {
      show: (mateId, rect) => { if (mac && (!rect || mate(mateId))) mac.browser.show(mateId, rect); },
      go: async (mateId, where) => { if (mac && mate(mateId)) await mac.browser.go(mateId, where); },
      page: (mateId) => mac?.page(mateId),
    },
    openFiles: async (mateId) => { if (mac?.guests.has(mateId)) await mac.openFolder(mac.guests.files(mateId)); },
  };
}

module.exports = { createHands };
