// What a mate does and when: its turns, one at a time, on the agent its owner chose; messages and
// routines waiting their turn; and the questions a turn stops for. No Electron in this file and
// everything it touches is handed in, so tests run it with stand-ins.
//
//   store    store.cjs
//   agents   { claude: { run, forget }, codex: { run, forget } }       agents/*.cjs
//   door     { open(mateId) => Promise<{ server, close() }> }          tools.cjs
//   browser  { remove(mateId) }                                        browser.cjs
//   models   { fit, turn }: what of a mate's model, effort and Fast its agent has      models.cjs
//   notify   ({ mateId, kind, title, body }), as notices.cjs takes them: something its owner may want to know now
//   on       { state(), item(mateId, item), cleared(mateId), notes(mateId, text), routines(mateId, list),
//              limits(agent, { plan?, windows }), spent(agent), activity() }: what a turn said of its plan, that one
//              ended, and that there is more, or less, to see of what was done
//   elsewhere(mateId, agent, mark) => Promise<null | { items, all, open, mark }>: what was said on the mate's other sides
//            (pairs.cjs) after `mark` (null: everything; undefined: from before marks were kept here); `all`: false when there is more
//            before that; `open`: the other side is still at work on the last of it; `mark`: up to where that goes, for the next time
//   speaker  () => who is signed in to Mates Cloud, or null: what is said here is kept with it, since only its own person's is ever copied there
//   tell     (mateId, what, signal) => the words a mate is told of what it does not know (summaries.cjs)
//   boards   () => whether it has the tools of the project boards (board-tools.cjs)
//   lessons  () => whether it has the tools of the lessons (lesson-tools.cjs)
//   share    (id) => whether this one has those of its copy to share (share-tools.cjs)
//   apps     () => app-tools.cjs, or null: what came of the apps it had built is told with its next turn, which that does not start
//   phone    () => phone-tools.cjs, or null: its number, and what came of its calls, told in the same way
//   locale   how its owner writes a time; left out, the 24 hour clock

const { avatarId, newId } = require("./store.cjs");
const { cleanSchedule, nextAfter, say, takeDue } = require("./schedule.cjs");
const { systemPrompt, stamp, answering } = require("./prompt.cjs");
const { turnsOf, pageOf } = require("./activity.cjs");
const { APPROVALS } = require("./approval.cjs");
const { merge, handover } = require("./same-chat.cjs");
const { sitesIn, withKnown, isSame } = require("./known.cjs");

const AT_ONCE = 3;
const TICK = 30_000;
const MAX_CHAT = 2000;
const MAX_NOTES = 20_000;
const SITTING = 10 * 60_000; // changes its owner makes to the notes this close together are one
const MAX_REPLY = 2000;
const AGENTS = ["claude", "codex"];
const AS_SAVED = { fit: (_agent, mate) => mate, turn: async () => ({}) };

const line = (text, max) => String(text || "").replace(/\s+/g, " ").trim().slice(0, max);

function createEngine({ store, agents, door, browser, models = AS_SAVED, now = Date.now, notify = () => {}, on = {}, elsewhere = async () => null, tell = async (_id, what) => handover(what), speaker = () => null, boards = () => false, lessons = () => false, share = () => false, apps = () => null, phone = () => null, locale }) {
  const mates = new Map(); // id -> { queue: [], turn, doing, leaving }
  const needs = new Map(); // need id -> { need, settle(reply) }
  let timer = null, closing = false;

  const live = (id) => {
    store.mate(id); // throws for a mate that is not there
    if (!mates.has(id)) mates.set(id, { queue: [], turn: null, doing: null, leaving: null, typed: 0 });
    return mates.get(id);
  };
  const changed = () => on.state?.();
  const needsOf = (id) => [...needs.values()].filter((n) => n.need.mateId === id);

  // ---- the conversation ----

  function put(id, item) {
    const items = store.chat(id).filter((i) => i.id !== item.id);
    items.push(item);
    store.saveChat(id, items.slice(-MAX_CHAT));
    on.item?.(id, item);
    return item;
  }
  /** An item where it stands in the chat; `fresh`: as a new one, at the end. */
  function place(id, item, fresh) {
    if (fresh) return void put(id, item);
    const items = store.chat(id), at = items.findIndex((i) => i.id === item.id);
    if (at < 0) return;
    store.saveChat(id, items.with(at, item));
    on.item?.(id, item);
  }
  const add = (id, kind, text, more) => put(id, { id: newId(), at: now(), kind, text, ...more });
  const by = (who) => (who ? { by: who } : {});
  /** A message whose turn has come moves to the end, below what was said while it waited. */
  function unqueue(id, itemId, at = now()) {
    const item = store.chat(id).find((i) => i.id === itemId);
    if (!item) return;
    const { queued, ...rest } = item;
    put(id, { ...rest, at });
  }

  // ---- turns ----

  /** Turns really at work. One stopped at a question gives up its place, or three unanswered ones would hold up every mate. */
  const atWork = () => [...mates].filter(([id, m]) => m.turn && !needsOf(id).length).length;

  function enqueue(id, job) {
    live(id).queue.push({ ...job, since: now() });
    pump();
    changed();
  }

  function pump() {
    if (closing) return;
    let empty = false;
    const ready = [...mates].filter(([, m]) => !m.turn && !m.leaving && m.queue.length).sort((a, b) => a[1].queue[0].since - b[1].queue[0].since);
    for (const [id, m] of ready) {
      if (atWork() >= AT_ONCE) return;
      const job = m.queue.shift();
      // Messages sent one after the other while the mate was busy are read together, as a person would.
      if (job.kind === "message") while (m.queue[0]?.kind === "message") { const next = m.queue.shift(); job.items.push(...next.items); job.text += `\n\n${next.text}`; }
      // What there is to tell is asked for only now: more may have come while it waited, or its chat was cleared.
      if (job.kind === "news") { const told = job.take(); if (!told) { empty = true; continue; } Object.assign(job, told); }
      begin(id, m, job);
    }
    if (empty) pump(); // its place is free
  }

  /** News of work this mate gave to somebody else: a turn of its own, once it is free. `take`: () => { text, by }, or null when there is nothing (jobs.cjs). */
  function news(id, take) {
    if (closing || !store.has(id)) return;
    const m = live(id);
    if (!m.leaving && !m.queue.some((j) => j.kind === "news")) enqueue(id, { kind: "news", take });
  }

  function begin(id, m, job) {
    const turn = { job, since: now(), stopped: false, child: null, said: "", kept: false, shut() {}, gone: new AbortController() };
    m.turn = turn;
    m.doing = "Thinking";
    turn.over = work(id, m, turn).catch((e) => ({ error: e.message })).then((end) => finish(id, m, turn, end || {}));
  }

  async function work(id, m, turn) {
    const { job } = turn;
    if (job.kind === "message") for (const itemId of job.items) unqueue(id, itemId);
    else if (job.kind === "news") job.items = [add(id, "user", job.text, { event: true, ...by(job.by) }).id];
    else job.items = [add(id, "user", job.task, { routine: job.name, ...by(speaker()) }).id];
    // What it answers is of whoever asked. Messages of two people read together are of neither.
    const askers = new Set(store.chat(id).filter((i) => i.by && job.items.includes(i.id)).map((i) => i.by));
    turn.by = askers.size > 1 ? "several" : [...askers][0];
    // Kept until the turn ends, so a turn cut by the app closing is told apart on the next start.
    store.updateMate(id, { turn: { at: now() } });
    changed();

    const open = await door.open(id);
    turn.shut = () => open.close();
    try {
      let end = await attempt(id, m, turn, open.server, true);
      // The agent no longer has the conversation (cleared, or signed in as someone else): start a new one.
      if (end.gone && !turn.stopped) end = await attempt(id, m, turn, open.server, false);
      return end;
    } finally { open.close(); }
  }

  async function attempt(id, m, turn, server, keep) {
    const chosen = store.mate(id), { agent } = chosen, runsOn = await models.turn(agent, chosen);
    const { job } = turn, { session, what, marks } = await untold(id, agent, { keep, skip: job.items });
    // What this turn itself just added is not in it. It goes with the message and not into the instructions, which are
    // given anew each turn: there it would be forgotten by the next one.
    const [missed] = await Promise.all([tell(id, what, turn.gone.signal), phone()?.look(id)]);
    if (turn.stopped || closing) return { stopped: true };
    // Written before the agent is asked, with what it was before: a turn that ends, or is cut, before the agent has it gives it back (`unasked`).
    const had = { ...store.mate(id), ...unasked(store.mate(id)) };
    store.updateMate(id, { knows: { ...had.knows, [agent]: marks.knows }, heard: { ...had.heard, [agent]: marks.heard }, turn: { at: had.turn?.at ?? now(), asking: { agent, knows: had.knows?.[agent], heard: had.heard?.[agent] } } });
    const mate = { ...store.mate(id), agent };
    const asked = job.kind === "routine" ? `This is your routine "${job.name}", started by the app because it is time. Nobody has just written to you.\n\n${job.task}` : job.text;
    const news = apps()?.news(id) || "", calls = phone()?.news(id) || "";
    const behind = [missed, news && `From the app, about your owner's apps:\n${news}`, calls && `${phone().ENDED}\n${calls}`].filter(Boolean).join("\n\n");
    const before = behind && `Background, not a request:\n\n${behind}\n\n---\n\nNow:\n\n`;
    return new Promise((resolve) => {
      turn.child = agents[mate.agent].run({
        cwd: store.files(id),
        system: systemPrompt({ mate, notes: store.notes(id), routines: store.routines(id), boards: boards(), apps: Boolean(apps()?.here()), lessons: lessons(), share: share(id), phone: phone()?.of(id), now: now() }),
        prompt: before + stamp(now()) + asked,
        session,
        on: runsOn,
        tools: server,
        onEvent(e) {
          if (e.kind === "done") { if (!closing) on.spent?.(mate.agent); return resolve(e); }
          if (e.kind === "limits") return on.limits?.(mate.agent, e); // true of the plan, whatever becomes of the turn
          if (turn.stopped || closing) return;
          if (e.kind === "session") {
            apps()?.heard(id, news);
            phone()?.heard(id, calls);
            // Each agent's own stays, with the place up to which it knows this chat: back on it, it is told the rest.
            // Every one it ever began is written down too, to be deleted with the chat.
            const { conversations = [], sessions, turn: at } = store.mate(id), known = conversations.some((c) => c.id === e.id);
            turn.agent = agent;
            store.updateMate(id, { sessions: { ...sessions, [agent]: e.id }, turn: { at: at?.at ?? now(), agent }, ...(e.id === session ? {} : { context: undefined }), ...(known ? {} : { conversations: [...conversations, { agent: mate.agent, id: e.id, ...(e.home ? { home: e.home } : {}) }] }) });
          } else if (e.kind === "context") {
            store.updateMate(id, { context: { agent: mate.agent, used: e.used, of: e.of } });
            changed();
          } else if (e.kind === "text") {
            turn.said = e.text;
            m.doing = "Thinking";
            add(id, "mate", e.text, by(turn.by));
            changed();
          } else if (e.kind === "step") step(id, e);
        },
      });
    });
  }

  /** The last thing said in the chat, of what no longer waits. */
  const lastOf = (id) => store.chat(id).findLast((i) => !i.queued)?.id ?? null;
  /** What an agent knows is a place in the chat and not a time: a clock may be set back. A number is from before that. One that is not there any more was among the oldest. */
  const after = (items, mark) => (typeof mark === "number" ? items.filter((i) => i.at > mark) : items.slice(items.findIndex((i) => i.id === mark) + 1));
  /** What an agent is taken to know, as before a turn it never heard of. */
  const unasked = ({ turn, knows, heard }) => (turn?.asking ? { knows: { ...knows, [turn.asking.agent]: turn.asking.knows }, heard: { ...heard, [turn.asking.agent]: turn.asking.heard } } : {});
  /** What this agent does not know of the chat, every side of it, as `what` of same-chat.cjs, the conversation it goes on with, and up to where it knows it once told. */
  async function untold(id, agent, { keep = true, skip = [] } = {}) {
    const mate = { ...store.mate(id), ...unasked(store.mate(id)) }, session = keep ? mate.sessions?.[agent] : undefined;
    const mark = session ? mate.heard?.[agent] : null, there = await elsewhere(id, agent, mark), chat = store.chat(id);
    // One from before this was written down was the only one its mate had, and knows all of it.
    const mine = session && mate.knows?.[agent] === undefined ? [] : after(chat, session ? mate.knows[agent] : null);
    const items = merge({ mac: mine.filter((i) => !i.queued && !skip.includes(i.id)), cloud: there?.items || [], from: null });
    return { session, marks: { knows: lastOf(id), heard: there ? there.mark : mark }, what: { items, first: !session, begins: there?.all ?? true, open: there?.open, name: mate.name, agent, lookup: true } };
  }

  /** Something the mate is doing: a line in the chat, and a shorter phrase beside its name. */
  function step(id, { text, doing, app, share: copy }) {
    const m = mates.get(id);
    if (!m?.turn || m.turn.stopped) return;
    if (text) add(id, "step", line(text, 300), { ...(app ? { app } : {}), ...(copy ? { share: true } : {}) });
    m.doing = doing || "Working";
    changed();
  }

  function finish(id, m, turn, end) {
    for (const n of needsOf(id)) n.settle({ answer: "no" });
    if (closing) return; // the note is written on the next start
    m.turn = null;
    m.doing = null;
    const mate = store.mate(id);
    if (turn.stopped) add(id, "note", "Stopped.");
    else if (end.error) { add(id, "error", String(end.error)); console.error(`[mates] ${mate.agent} could not finish a turn: ${end.error}`); }
    store.updateMate(id, { turn: undefined, ...(turn.agent ? { knows: { ...mate.knows, [turn.agent]: lastOf(id) } } : unasked(mate)), ...(turn.stopped ? {} : { unread: true }) });
    if (!turn.stopped) notify({ mateId: id, title: mate.name, ...(end.error ? { kind: "failed", body: "Could not finish. Open the chat to see why." } : { kind: "done", body: line(turn.said || "Finished.", 200) }) });
    on.activity?.();
    changed();
    pump();
  }

  /** Ends the turn under way; what is still waiting goes next. Resolves when the agent has really gone. */
  async function stop(id) {
    const turn = live(id).turn;
    if (!turn) return;
    if (!turn.stopped) {
      turn.stopped = true;
      turn.gone.abort();
      turn.shut(); // first of all: the agent may take seconds to go, and could act in them
      mates.get(id).doing = "Stopping";
      for (const n of needsOf(id)) n.settle({ answer: "no" });
      turn.child?.stop();
      changed();
    }
    await turn.over;
  }

  // ---- needs ----

  /** `yes` says the same as `answer`, for browser.cjs. */
  const said = (answer, text) => ({ answer, yes: answer !== "no", ...(text ? { text: String(text).slice(0, 20_000) } : {}) });

  /** Asks its owner and waits, for as long as it takes. Without a turn to go back to, the answer is no. */
  function ask(mateId, { kind, title, site, why, fields, choices, always, outside }, signal) {
    const m = mates.get(mateId);
    if (closing || !m?.turn || m.turn.stopped || signal?.aborted) return Promise.resolve(said("no"));
    return new Promise((resolve) => {
      const need = JSON.parse(JSON.stringify({ id: newId(), mateId, at: now(), kind, title: String(title), site, why, fields, choices, outside, ...(kind === "approve" ? { always: always || null } : {}) }));
      const settle = (reply) => {
        if (!needs.delete(need.id)) return;
        signal?.removeEventListener("abort", gone);
        resolve(said(reply.answer, reply.text));
        changed();
      };
      const gone = () => settle({ answer: "no" });
      signal?.addEventListener("abort", gone);
      needs.set(need.id, { need, settle });
      notify({ mateId, kind: "needs", title: `${store.mate(mateId).name} needs you`, body: line(need.title, 200) });
      changed();
      pump(); // this turn's place is free meanwhile
    });
  }

  /** Its owner has just said always for this outside agent: what still waits for it does not offer that again. */
  function isAlways(agent) {
    for (const { need } of needs.values()) if (need.outside?.agent === agent) need.always = null;
    changed();
  }

  function answer(needId, reply) {
    const n = needs.get(needId);
    if (!n) return; // answered already, or its turn is over
    const { need } = n, always = reply?.answer === "always" && Boolean(need.always); // where it was not offered it is a plain yes
    const yes = reply?.yes === true || reply?.answer === "yes" || reply?.answer === "always", text = String(reply?.text || "").trim();
    // The chat keeps what was asked and what was said, since the card itself goes away.
    if (need.kind === "question") {
      add(need.mateId, "mate", need.title, by(mates.get(need.mateId)?.turn?.by));
      add(need.mateId, text || yes ? "user" : "note", text || (yes ? "Yes" : "Not answered."), text || yes ? { answer: true, ...by(speaker()) } : {});
    } else if (need.kind === "approve") add(need.mateId, "note", `You said ${always ? "always" : yes ? "yes" : "no"}: ${need.title}${text ? ` (${text})` : ""}`, by(speaker()));
    else add(need.mateId, "note", yes ? "You handed the computer back." : "You did not take over the computer.");
    n.settle({ answer: always ? "always" : yes ? "yes" : "no", text });
  }

  // ---- routines ----

  /** Not a second time while the last one is still waiting or running. */
  function startRoutine(id, r) {
    const m = live(id), same = (j) => j?.kind === "routine" && j.routineId === r.id;
    if (same(m.turn?.job) || m.queue.some(same)) return;
    enqueue(id, { kind: "routine", routineId: r.id, name: r.name, task: r.task });
  }
  /** Refused while the mate is being removed or its chat cleared: what came in then would be lost, or come back. */
  const here = (id) => { const m = live(id); if (m.leaving) throw new Error(m.leaving); return m; };
  async function leave(id, why, act) {
    const m = here(id);
    m.leaving = why;
    try { return await act(m); } finally { m.leaving = null; }
  }
  const saveRoutines = (id, list) => { store.saveRoutines(id, list); on.routines?.(id, routines(id)); };
  const routines = (id) => store.routines(id).map((r) => ({ ...r, said: say(r.schedule, locale) }));

  /** The routine as it would be kept, or an Error that says what is wrong with it. */
  function draftRoutine(id, { id: routineId, name, task, schedule, paused }) {
    const list = store.routines(id), old = list.find((r) => r.id === routineId);
    if (routineId && !old) throw new Error("There is no such routine.");
    const next = { id: old?.id || newId(), name: line(name ?? old?.name, 80), task: String(task ?? old?.task ?? "").trim().slice(0, 8000), schedule: cleanSchedule(schedule ?? old?.schedule), paused: Boolean(paused ?? old?.paused), ...(old?.lastAt ? { lastAt: old.lastAt } : {}) };
    if (!next.name) throw new Error("Give the routine a name.");
    if (!next.task) throw new Error("Say what the routine should do.");
    if (!old && list.length >= 50) throw new Error("A mate can have 50 routines at most.");
    // Renaming one does not move its next time; a new time, or switching it on again, does.
    const kept = old && !old.paused && JSON.stringify(old.schedule) === JSON.stringify(next.schedule);
    next.nextAt = kept ? old.nextAt : nextAfter(next.schedule, now());
    return { ...next, said: say(next.schedule, locale) };
  }
  function saveRoutine(id, wanted) {
    const { said: when, ...next } = draftRoutine(id, wanted), list = store.routines(id), old = list.find((r) => r.id === next.id);
    saveRoutines(id, old ? list.map((r) => (r === old ? next : r)) : [...list, next]);
    return { ...next, said: when };
  }

  function removeRoutine(id, routineId) {
    const list = store.routines(id), m = live(id);
    if (!list.some((r) => r.id === routineId)) throw new Error("There is no such routine.");
    m.queue = m.queue.filter((j) => j.routineId !== routineId);
    saveRoutines(id, list.filter((r) => r.id !== routineId));
    changed();
  }

  function tick() {
    if (closing) return;
    for (const { id } of store.mates()) {
      if (mates.get(id)?.leaving) continue; // still due when that is over
      try {
        const list = store.routines(id), { due, next } = takeDue(list, now());
        if (next.some((r, i) => r !== list[i])) saveRoutines(id, next);
        for (const r of due) startRoutine(id, r);
      } catch (e) { console.error(`[mates] the routines of ${id} could not be read: ${e.message}`); } // one bad file must not hold up the others
    }
  }

  // ---- starting and closing ----

  /** What the last run left unfinished is said, never run again by itself: half of it may already be done. */
  function recover() {
    for (const mate of store.mates()) try { recoverOne(mate); } catch (e) { console.error(`[mates] ${mate.id}: ${e.message}`); } // it is shown with its problem
  }
  function recoverOne(mate) {
    const all = store.chat(mate.id), waiting = all.filter((i) => i.queued), said = all.filter((i) => !i.queued);
    waiting.forEach((i) => unqueue(mate.id, i.id, i.at));
    if (mate.turn) add(mate.id, "note", `The app closed while ${mate.name} was working on this, so it was not finished. Send a message if you want ${mate.name} to go on.`);
    if (waiting.length) add(mate.id, "note", `The app closed before ${mate.name} read your last ${waiting.length === 1 ? "message" : "messages"}. Send it again if you still want it done.`);
    if (mate.turn || waiting.length) store.updateMate(mate.id, { turn: undefined, unread: true, ...(mate.turn?.agent ? { knows: { ...mate.knows, [mate.turn.agent]: said.at(-1)?.id ?? null } } : unasked(mate)) });
  }
  function start() { recover(); tick(); timer = setInterval(tick, TICK); timer.unref?.(); }
  /** The app is quitting: every open question is answered no and every agent is stopped. */
  async function close() {
    closing = true;
    clearInterval(timer);
    const turns = [...mates.values()].map((m) => m.turn).filter(Boolean);
    turns.forEach((t) => { t.gone.abort(); t.shut(); });
    for (const n of [...needs.values()]) n.settle({ answer: "no" });
    turns.forEach((t) => t.child?.stop());
    await Promise.all(turns.map((t) => t.over));
  }

  // ---- mates ----

  /** Deletes the conversations this mate had in Claude's and Codex's own history: those written down here, no others. Returns those that are still there. */
  async function forgetConversations(id) {
    const all = store.mate(id).conversations || [], left = [];
    for (const agent of new Set(all.map((c) => c.agent))) {
      const mine = all.filter((c) => c.agent === agent);
      try { left.push(...await agents[agent].forget(mine)); } catch (e) { console.error(`[mates] the conversations ${agent} keeps of ${id} could not be deleted: ${e.message}`); left.push(...mine); }
    }
    return left;
  }

  /** Something its owner lets it do without asking (known.cjs). */
  function remember(id, item) {
    const had = store.mate(id).known || [], known = withKnown(had, item);
    if (known !== had) store.updateMate(id, { known });
  }

  // ---- notes ----

  /** `by`: "mate" when a turn does it. What a change takes out can be had back from the last ten. */
  function saveNotes(id, text, by) {
    const next = String(text), old = store.notes(id), m = live(id);
    if (next.length > MAX_NOTES) throw new Error(`Notes can be ${MAX_NOTES} characters long at most. Shorten them first.`);
    // Once for each turn, and for each sitting of its owner, or many small changes would push the good ones out.
    if (old.trim() && !next.startsWith(old.trimEnd())) {
      if (by === "mate" ? !m.turn?.kept : now() - m.typed > SITTING) store.keepNotes(id);
      if (by === "mate" && m.turn) m.turn.kept = true;
      if (by !== "mate") m.typed = now();
    }
    // Notes hold what those who used the mate told it, so whose they are is known before they are written.
    const who = speaker(), { notesBy = [] } = store.mate(id);
    if (who && next !== old && !notesBy.includes(who)) store.updateMate(id, { notesBy: [...notesBy, who] });
    store.saveNotes(id, next);
    on.notes?.(id, store.notes(id));
  }

  const approvalOf = (mate) => (APPROVALS.includes(mate.approval) ? mate.approval : "ask");
  const knownAgent = (agent) => { if (!AGENTS.includes(agent)) throw new Error("Choose Claude or Codex."); return agent; };

  return {
    /** Whether this turn is on its owner's own message, and not a routine or news. */
    ownerTurn: (id) => live(id).turn?.job.kind === "message",
    start, close, tick, stop, ask, answer, isAlways, step, place, news, routines, draftRoutine, saveRoutine, removeRoutine, remember,
    /** What came before the first item of `chat`, which here is all there is: nothing. */
    older: async (id) => { store.mate(id); return false; },
    /** What the next message would come with, now. */
    untold: async (id) => (await untold(id, store.mate(id).agent)).what,
    /** Everything said in this chat, on both sides. */
    whole: async (id) => merge({ mac: store.chat(id), cloud: (await elsewhere(id, store.mate(id).agent, null))?.items || [], from: null }),
    known: (id) => { store.mate(id); return store.mate(id).known || []; },
    forget(id, item) { store.updateMate(id, { known: (store.mate(id).known || []).filter((k) => !isSame(k, item || {})) }); },
    /** Something the app tells its owner in the chat. */
    tell: (id, text, at = now()) => put(id, { id: newId(), at, kind: "note", text }),
    working: () => atWork(),
    needs: () => [...needs.values()].map((n) => n.need),
    has: (id) => store.has(id),
    /** What it may do without asking, as its owner has it now. Nothing a mate can call changes it. */
    approval: (id) => approvalOf(store.mate(id)),
    /** What its mates did, a page at a time. A chat that cannot be opened says so in the list of mates. */
    activity: {
      get: (cursor) => pageOf(store.mates().flatMap(({ id }) => { try { return turnsOf(id, store.chat(id), Boolean(mates.get(id)?.turn)); } catch { return []; } }), cursor),
    },
    mates: () => store.mates().map(({ id, name, job, face, avatar, voice, agent, template, createdAt, unread, problem, model, effort, fast, approval, context }) => {
      const m = mates.get(id), waiting = needsOf(id).length > 0, busy = Boolean(m?.turn || m?.queue.length);
      return {
        id, name, job, face, avatar: avatar ?? null, ...(voice ? { voice } : {}), agent, template: template || null, createdAt, unread: Boolean(unread), problem: problem || store.problem(id),
        ...models.fit(agent, { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(fast ? { fast } : {}) }), approval: approvalOf({ approval }),
        ...(context?.agent === agent ? { context: { used: context.used, of: context.of } } : {}),
        status: waiting ? "waiting" : busy ? "working" : "idle",
        since: m?.turn ? m.turn.since : null,
        doing: waiting ? "Waiting for you" : m?.turn ? m.doing : busy ? "Waiting for another mate to finish" : null,
      };
    }),
    chat: (id) => { store.mate(id); return store.chat(id); },

    create({ name, job, face, avatar, voice, agent, template, model, effort, fast }) {
      const { id } = store.createMate({ name, job, face, avatar, voice, template, agent: knownAgent(agent) });
      if (model || effort || fast) store.updateMate(id, models.fit(agent, { model, effort, fast }));
      changed();
      return id;
    },
    update(id, patch = {}) {
      const next = {};
      if (patch.name !== undefined) next.name = line(patch.name, 40) || store.mate(id).name;
      if (patch.job !== undefined) next.job = String(patch.job).trim().slice(0, 4000);
      if (patch.linkJob !== undefined) next.linkJob = String(patch.linkJob).trim().slice(0, 4000); // the job as a stranger wrote it (pairs.cjs)
      if (patch.face !== undefined) next.face = String(patch.face);
      // Another animal is chosen in place of its own avatar, as on the server.
      if (patch.avatar !== undefined || (next.face !== undefined && next.face !== store.mate(id).face)) next.avatar = avatarId(patch.avatar);
      if (patch.voice !== undefined) next.voice = String(patch.voice).slice(0, 40);
      if (patch.agent !== undefined) next.agent = knownAgent(patch.agent);
      if (patch.approval !== undefined) { if (!APPROVALS.includes(patch.approval)) throw new Error("Choose one of the approval modes."); next.approval = patch.approval; }
      if (["agent", "model", "effort", "fast"].some((k) => patch[k] !== undefined)) {
        // What another model, or the other agent, does not have falls away for good and does not come back by itself.
        const had = store.mate(id), agent = next.agent || had.agent, moved = agent !== had.agent;
        const { model, effort, fast } = models.fit(agent, { ...(moved ? {} : { model: had.model }), effort: had.effort, fast: moved ? false : had.fast, ...Object.fromEntries(["model", "effort", "fast"].filter((k) => k in patch).map((k) => [k, patch[k] || undefined])) });
        Object.assign(next, { model: model && String(model), effort: effort && String(effort), fast: fast ? true : undefined });
      }
      store.updateMate(id, next);
      changed();
    },
    async remove(id) {
      if (store.mates().find((m) => m.id === id)?.problem) { // nothing of it can run
        await browser?.remove(id);
        store.removeMate(id);
        return changed();
      }
      await leave(id, "This mate is being removed.", async (m) => {
        m.queue = [];
        await stop(id);
        await browser?.remove(id);
        const left = await forgetConversations(id);
        store.updateMate(id, { sessions: {}, conversations: left });
        store.removeMate(id);
        mates.delete(id);
      });
      on.activity?.();
      changed();
    },

    /**
     * `replyTo`: the item it answers. One that is gone, or that nobody said, is left out. `reply`: that item itself, when it
     * is of the mate's other side. `note`: a line above the message.
     */
    send(id, text, { replyTo, reply: answers, note } = {}) {
      const said = String(text || "").trim().slice(0, 50_000);
      if (!said) return;
      const to = answers || replyTo && store.chat(id).find((i) => i.id === replyTo && ["user", "mate"].includes(i.kind));
      const reply = to ? { reply: { id: to.id, kind: to.kind, text: to.text.slice(0, MAX_REPLY) } } : {};
      const m = here(id);
      if (note) add(id, "note", note);
      const item = add(id, "user", said, { ...reply, ...by(speaker()), ...(m.turn || m.queue.length || atWork() >= AT_ONCE ? { queued: true } : {}) });
      // A site its owner names is one they mean it to use.
      for (const site of sitesIn(said)) remember(id, { site });
      enqueue(id, { kind: "message", items: [item.id], text: answering(item) });
    },
    seen(id) { if (store.mate(id).unread) { store.updateMate(id, { unread: false }); changed(); } },
    /** The chat, and the agent's own memory of it. Notes, files and routines stay. */
    async clearChat(id) {
      await leave(id, "This chat is being cleared.", async (m) => {
        m.queue = m.queue.filter((j) => j.kind === "routine");
        await stop(id);
        const left = await forgetConversations(id);
        store.setChatAside(id);
        store.saveChat(id, []);
        on.cleared?.(id);
        on.activity?.();
        store.updateMate(id, { sessions: {}, jobs: undefined, apps: undefined, calls: undefined, knows: undefined, heard: undefined, conversations: left, context: undefined, unread: false });
        if (left.length) add(id, "note", `${left.some((c) => c.agent === "claude") ? "Claude" : "Codex"} still keeps a copy of the old chat in its own history: it could not be deleted.`);
      });
      pump();
      changed();
    },
    runRoutine(id, routineId) {
      const r = store.routines(id).find((x) => x.id === routineId);
      if (!r) throw new Error("There is no such routine.");
      here(id);
      startRoutine(id, r);
    },

    notes: (id) => { store.mate(id); return store.notes(id); },
    /** Everyone who was signed in when they were changed. */
    notesBy: (id) => store.mate(id).notesBy || [],
    saveNotes,
  };
}

module.exports = { createEngine };
