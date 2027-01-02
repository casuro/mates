// Wingmate: the person says what they want, and it is done on their whole Mac. One press opens a small bar at the notch (mac-bar.cjs) and
// listens, does what was said, and listens again; silence closes it, and another press stops all of it. The work is done by a program of its own (mac-engine.cjs), which speaks JSON lines: one `do` to it, one `is` from
// it. It is started by the first press, and ended a few minutes after the bar was closed. No Electron in this file, so tests run it with a stand-in.
//
// It can also teach (`teach`): the person does each step of a lesson (lessons.cjs) themself, and the program says what came of each turn: the next
// step, this one still, one back. A lesson never acts by itself: it shows a step only when the person asked for that, and never on Autopilot.
//
//   engine   mac-engine.cjs
//   dir      the program's own folder
//   here     () => whether there is an AI to ask (mac-choice.cjs)
//   open     () => a promise of { baseUrl, token, planner, quick, expiresAt }: where the program asks it, until then
//   warm     () the bar was opened: `open` comes soon
//   shut     () what `open` started is not needed: the program has ended, or waits for the person
//   problem  () => why the last thing it asked got no answer, for the person, or null: said in place of the program's own words
//   payer    () => a word that changes with what `open` leads to and who pays for it
//   names      () => what speech recognition should know, as `namesOf` gives it
//   autopilot  () => whether what is said next is done without asking yes or no
//   text       () => { size, stay }: how its text on the screen looks from what is said next on (mac-choice.cjs)
//   on       (state): see `Wingmate` in src/types.ts
//   log      (text) what the program writes beside its lines
//   unused               ms: a question or a permission waits before `shut`
//   idle, start          ms: until it is ended, and it may take to start
//   said, unsaid         ms: words said while it works stay in place of the step after their end, and without one
//   shows                ms: a job that is `done` or `failed` stays in the bar before it listens again
//   silence, letGo       ms: it listens without hearing a word before the bar closes, and it may take to stop what it does before it is ended
//   deaf                 ms: it listens without a sound level, which also silence has, before the microphone counts as dead
//   alone, finished      ms: a lesson is open without anything happening before it closes, and its end is shown

const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const { createInterface } = require("node:readline");
const { trying } = require("./mac-engine.cjs");

/** What macOS has to allow, in the order it is asked for. */
const ALLOW = { microphone: "Let Mates hear you", accessibility: "Let Mates click and type", input: "Let Mates notice Esc", screen: "Let Mates see your screen" };
const FETCH = { offline: "Wingmate could not be downloaded: this Mac is offline.", download: "Wingmate could not be downloaded." };
const BROKE = "Wingmate stopped unexpectedly. Try again.";
const EARLY = 5 * 60_000; // ms before its hour ends a new token is fetched
const GRANTED = 10_000; // ms after something was allowed in which macOS may close the program to let it have it
const REVIVALS = 3; // starts in a row after such an end, until something else is allowed
const LOOKS = 12; // times it looks by itself whether one step of a lesson is done, each of which costs, until the person speaks
const AGAIN = 300; // ms before listening again when nothing was said

/** The words that speech recognition would not know, for a `talk`: ours, the mates and the projects, as they are said: of a name over three words the first two. */
function namesOf({ mates, projects }) {
  const seen = new Map();
  for (const name of ["Casuro", "Wingmate", "Mates", ...mates.map((m) => m.name), ...(projects ?? []).filter((p) => !p.inbox).map((p) => p.name)]) {
    const words = name.trim().split(/\s+/), short = (words.length > 3 ? words.slice(0, 2) : words).join(" "), key = short.toLowerCase();
    if (short && !seen.has(key)) seen.set(key, short);
  }
  return [...seen.values()].slice(0, 30);
}

function createMacControl({ engine, dir, here, payer, open, shut, autopilot, text, names = () => [], warm = () => {}, problem = () => null, on, level = () => {}, log = () => {}, silence = 30_000, deaf = 3000, letGo = 2000, idle = 3 * 60_000, unused = 5 * 60_000, shows = { done: 600, failed: 2000 }, said = 1500, unsaid = 4000, alone = 10 * 60_000, finished = 5000, start: patience = 60_000 }) {
  let view = null; // what the bar shows; null: it is closed
  let press = 0; // counts the presses, so that what belongs to an earlier one is dropped
  let helper = null; // { child, allowed, began, up, until, payer, renewing, letsGo: { id, settle } of what was stopped }
  let job = null; // the id of what is said or done now
  let ask = null; // the question it waits with
  const SHOW = Symbol("show"); // `ask`, when the question is its own: whether to do a step of the lesson
  let doing = null; // what the bar shows of the job when nobody speaks
  let lesson = null; // what is taught: { title, about, steps, at, why: what its next turn is for ("begin", "wait" or "show"), looks, over: it is finished }
  let aside = null; // runs while words said in the middle of a job are shown in its place
  let pause = null, ending = null, quiet = null, waiting = null;
  let granted = 0, revivals = 0; // when something was last allowed, and how often the program was started again since
  let hears = null; // runs out when the microphone gives nothing
  let stopping = null; // settled once what was stopped has ended, or the program with it

  let offered = false;
  /** The bar is open and it goes on by itself: not where it only says why it could not. */
  const live = () => Boolean(view && (helper || view.phase !== "failed"));
  const state = () => (engine.available() && here() ? { on: Boolean(view), ...(live() && { live: true }), ...view, ...(view && lesson && { lesson: seen() }) } : null);
  const seen = () => ({ title: lesson.title, at: lesson.at, of: lesson.steps.length, do: lesson.steps[lesson.at].do, ...(lesson.over && { over: true }) });
  function show(next) {
    view = next;
    if (!next?.words) { clearTimeout(aside); aside = null; }
    clearTimeout(waiting);
    if (["asking", "allow"].includes(next?.phase)) waiting = setTimeout(() => { shut(); if (helper) { clearTimeout(helper.renewing); helper.until = 0; } }, unused);
    on(state());
  }
  const tell = (line) => helper?.child.stdin.write(`${JSON.stringify(line)}\n`);

  // ---- the program ----

  function end() {
    shut();
    const old = helper;
    if (!old) return;
    helper = null;
    clearTimeout(old.renewing);
    old.child.stdin.end(`${JSON.stringify({ do: "quit" })}\n`);
    const late = setTimeout(() => old.child.kill("SIGKILL"), 3000);
    old.child.once("exit", () => clearTimeout(late));
  }

  /** With the bar closed it is ended after a while, unless something it drew is still on the screen, which would go with it. */
  function endLater() {
    clearTimeout(ending);
    if (view || helper?.drawn) return;
    ending = setTimeout(end, idle);
    ending.unref?.();
  }

  async function setUp(mine) {
    const now = payer();
    const { expiresAt, ...to } = await open();
    if (helper !== mine) return;
    tell({ do: "setup", ...to });
    mine.until = expiresAt;
    mine.payer = now;
    renewIn(mine, expiresAt - EARLY - Date.now());
  }
  /** While it runs, its token is never an old one. One that could not be had is asked for again. */
  function renewIn(mine, ms) {
    clearTimeout(mine.renewing);
    mine.renewing = setTimeout(() => {
      if (mine.payer !== payer()) return; // another counts from the next job, which `listen` sets up
      setUp(mine).catch(() => { if (helper === mine) renewIn(mine, 30_000); });
    }, Math.min(2 ** 31 - 1, Math.max(1000, ms)));
  }

  function begin() {
    if (helper) return helper.began;
    const models = engine.speech();
    const child = spawn(engine.program(), [], { env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("MATES_MAC_"))), ...trying(), MATES_EMBEDDED: "1", MATES_MAC_DATA: dir, ...(models && { MATES_MAC_MODELS: models }) }, stdio: ["pipe", "pipe", "pipe"] });
    const mine = helper = { child, allowed: null, until: 0 };
    mine.began = new Promise((yes, no) => {
      const late = setTimeout(() => no(new Error(BROKE)), patience);
      let ready = false;
      createInterface({ input: child.stdout }).on("line", (text) => {
        let line;
        try { line = JSON.parse(text); } catch { return log(text); }
        if (helper !== mine) return;
        if (line.is === "ready") ready = true;
        else heard(line, mine);
        if (ready && mine.allowed) { clearTimeout(late); mine.up = true; yes(); }
      });
      const gone = () => { clearTimeout(late); mine.letsGo?.settle(); no(new Error(BROKE)); if (helper !== mine) return; clearTimeout(mine.renewing); helper = null; if (view && !lesson?.over && !revive()) fail(BROKE); };
      child.on("error", gone);
      child.on("exit", gone);
    });
    mine.began.catch(() => {});
    child.stdin.on("error", () => {}); // it is gone, which `exit` says
    child.stderr.on("data", (text) => log(String(text).trimEnd()));
    return mine.began;
  }

  /** macOS closes a program it has just allowed something, and does not start it for us again. Then it goes on where it was. False: it ended for another reason. */
  function revive() {
    const closed = view.phase === "allow" || ((["starting", "listening"].includes(view.phase) || lesson?.why === "begin") && Date.now() - granted < GRANTED);
    if (!closed || revivals >= REVIVALS) return false;
    revivals++;
    hush();
    job = null;
    const round = press;
    clearTimeout(pause);
    pause = setTimeout(async () => {
      try { await begin(); } catch { if (round === press && helper) fail(BROKE); return; } // without `helper` it ended again, which came here by itself
      if (round === press) await listen();
    }, AGAIN);
    return true;
  }

  // ---- one thing after another, while the bar is open ----

  /** A word was heard, or nobody is listened to: the time without one begins again when it next listens. */
  const hush = () => { clearTimeout(quiet); quiet = null; };

  /** It cannot go on. The bar says why, until it is closed. */
  function fail(text) {
    hush();
    clearTimeout(pause);
    job = ask = null;
    if (lesson?.why === "show") lesson.why = "wait"; // another press goes on with the step, and does nothing by itself
    end();
    show({ phase: "failed", text });
  }

  async function listen() {
    clearTimeout(pause);
    const mine = helper, round = press;
    const missing = Object.keys(ALLOW).find((what) => !mine.allowed[what]);
    job = null;
    if (missing) hush();
    if (missing) return show({ phase: "allow", text: ALLOW[missing], what: missing });
    if (mine.until < Date.now() || mine.payer !== payer()) { // the first time, after a long sleep, and with another model or organization
      show({ phase: "starting", text: "" });
      try { await setUp(mine); } catch (e) { if (round === press && helper === mine) fail(e.message); return; }
      if (round !== press || helper !== mine) return;
      if (mine.payer !== payer()) return listen(); // changed meanwhile
    }
    job = crypto.randomUUID();
    if (lesson && lesson.why !== "wait") { // it does not listen now
      show(doing = { phase: "working", text: "" });
      // How its text looks it knows from the talk before.
      return tell(lesson.why === "show" ? { do: "run", id: job, text: lesson.steps[lesson.at].do, autopilot: false } : talk());
    }
    show({ phase: "listening", text: "" });
    quiet ??= setTimeout(stop, lesson ? alone : silence);
    tell(talk());
    const id = job;
    clearTimeout(hears);
    hears = setTimeout(() => { if (job === id && view?.phase === "listening") fail("I can't hear the microphone"); }, deaf);
  }
  const talk = () => ({ do: "talk", id: job, on: true, autopilot: !lesson && autopilot(), text: text(), names: names(), ...(lesson && { teach: { title: lesson.title, about: lesson.about, steps: lesson.steps, at: lesson.at, why: lesson.why, ...(lesson.looks >= LOOKS && { quiet: true }) } }) });
  const listenIn = (ms) => { clearTimeout(pause); pause = setTimeout(() => void listen(), ms); };

  function heard(line, mine) {
    if (line.is === "allowed") {
      const { is, ...allowed } = line;
      mine.allowed = allowed;
      if (view?.phase === "allow" && mine.up) { granted = Date.now(); void listen(); }
      return;
    }
    if (line.is === "drawn") { mine.drawn = line.count > 0; return endLater(); }
    if (line.is === "done" && line.id === mine.letsGo?.id) return mine.letsGo.settle();
    if (!view || lesson?.over) return;
    if (line.is === "level") { clearTimeout(hears); if (["listening", "working"].includes(view.phase) && Number.isFinite(line.level)) level(Math.min(1, Math.max(0, line.level))); return; } // for the bar alone; it is no word
    if (line.is === "failed") return fail(problem() ?? line.text);
    if (!job || line.id !== job) return;
    clearTimeout(hears);
    const text = ((line.is === "done" && !line.ok && !line.stopped && problem()) || String(line.text ?? "")).trim();
    if (text && line.is !== "done") hush();
    if (line.is === "looking") { // the person did something in a lesson
      hush();
      show(doing = { phase: "working", text: "" });
    } else if (line.is === "heard" && view.phase !== "listening") { // said while it works
      if (ask) return;
      if (!text) return show(doing);
      show({ phase: "working", text, words: true });
      clearTimeout(aside);
      aside = setTimeout(() => show(doing), line.final ? said : unsaid);
    } else if (line.is === "heard") {
      if (!line.final) { if (text) show({ phase: "listening", text }); } else if (text) show(doing = { phase: "working", text }); else listenIn(AGAIN);
    } else if (line.is === "step") {
      doing = { phase: "working", text, ...(Number.isInteger(line.display) && { display: line.display }) };
      if (!ask && !aside) show(doing);
    } else if (line.is === "ask") {
      ask = line.ask;
      show({ phase: "asking", text });
    } else if (line.is === "answered") { // they said something else in its place
      if (line.ask === ask) { ask = null; show(doing); }
    } else if (line.is === "done") {
      job = ask = null;
      if (line.stopped) return stop();
      if (!line.ok && text === "busy") return listenIn(AGAIN); // it has not yet let go of what was stopped before
      hush();
      if (lesson) return taught(line, text);
      if (line.ok && line.asks) return void listen(); // the person answers, or says nothing
      show(line.ok ? { phase: "done", text: "" } : { phase: "failed", text });
      listenIn(line.ok ? shows.done : shows.failed);
    }
  }

  // ---- a lesson ----

  /** To the step `by` from this one, from its beginning. False: that was the last. */
  function turn(by) {
    if (lesson.at + by >= lesson.steps.length) return false;
    Object.assign(lesson, { at: Math.max(0, lesson.at + by), why: "begin", looks: 0 });
    return true;
  }

  /** What came of a turn. */
  function taught(line, text) {
    const showed = lesson.why === "show";
    if (line.why === "acted") lesson.looks++; else if (line.why === "asked") lesson.looks = 0;
    lesson.why = showed && line.ok ? "begin" : "wait"; // what it showed may have done the step
    if (!line.ok) { show({ phase: "failed", text }); return listenIn(shows.failed); }
    if (!showed && line.lesson === "next" && !turn(1)) return finish();
    if (showed || line.lesson === "next") { show({ phase: "done", text: "" }); return listenIn(shows.done); }
    if (line.lesson === "end") return stop();
    if (line.lesson === "back" && line.why !== "begin") turn(-1); // else two steps could send each other back and on, with nobody there
    if (line.lesson === "show" && line.why === "asked") {
      // The step may be a stranger's words, and what they said was heard by the AI alone: only a yes to the step itself makes it theirs.
      ask = SHOW;
      return show({ phase: "asking", text: `Do this step for you?\n${lesson.steps[lesson.at].do}` });
    }
    void listen();
  }

  function finish() {
    press++;
    leave();
    lesson.over = true;
    show({ phase: "done", text: "" });
    pause = setTimeout(stop, finished);
  }

  async function start() {
    const round = ++press, gone = () => round !== press;
    granted = revivals = 0;
    clearTimeout(ending);
    show({ phase: "starting", text: "" });
    try {
      if (!engine.ready()) await engine.get((progress) => { if (!gone()) show({ phase: "downloading", text: "", progress }); });
      if (gone()) return;
      show({ phase: "starting", text: "" });
      warm();
      await stopping;
      if (gone()) return;
      await begin();
    } catch (e) { if (!gone()) fail(FETCH[e.code] ?? BROKE); return; }
    if (!gone()) await listen();
  }

  /** The person said stop: a program that does not say in time that `id` has ended is ended itself. The next press waits for either. */
  function letItGo(mine, id) {
    stopping = new Promise((settle) => {
      const late = setTimeout(() => { if (helper === mine) end(); settle(); }, letGo);
      mine.letsGo = { id, settle: () => { clearTimeout(late); mine.letsGo = null; settle(); } };
    });
  }

  /** Ends what is said or done. */
  function leave() {
    clearTimeout(pause);
    hush();
    if (job && ["working", "asking"].includes(view.phase)) letItGo(helper, job);
    tell({ do: "stop" });
    job = ask = null;
  }

  /** Ends what is said, done, taught or fetched, and closes the bar. */
  function stop() {
    if (!view) return;
    press++;
    engine.stop();
    leave();
    lesson = null;
    show(null);
    endLater();
  }

  return {
    state,
    /** The shortcut, and the row in the sidebar where it is not live. */
    toggle() { if (live()) stop(); else if (state()) void start(); }, // where it could not go on, a press tries again
    stop,
    /** Opens the bar with a lesson, in place of what it was doing. */
    teach({ title, about = "", steps }) {
      if (!state()) return;
      stop();
      lesson = { title, about, steps, at: 0, why: "begin", looks: 0 };
      void start();
    },
    /** "next" or "back", pressed in the bar: nobody is asked whether the step is done. */
    async move(to) {
      if (!lesson || lesson.over || !["next", "back"].includes(to) || !["starting", "listening", "working", "done"].includes(view?.phase)) return;
      if (!turn(to === "next" ? 1 : -1)) return finish();
      if (view.phase === "starting") return show(view); // it begins with that one
      const round = ++press;
      leave();
      show({ phase: "working", text: "" });
      try { await stopping; if (round === press) await begin(); } catch { if (round === press) fail(BROKE); return; }
      if (round === press) await listen();
    },
    allow(what) {
      if (view?.phase !== "allow" || !Object.hasOwn(ALLOW, what)) return;
      granted = Date.now();
      revivals = 0;
      tell({ do: "allow", what });
    },
    async answer(yes) {
      if (!ask) return;
      if (ask === SHOW) {
        ask = null;
        if (yes === true) lesson.why = "show";
        return listen();
      }
      const line = { do: "answer", id: job, ask, yes: yes === true }, mine = helper;
      ask = null;
      show({ phase: "working", text: view.text });
      if (mine.until < Date.now()) try { await setUp(mine); } catch (e) { if (job === line.id) fail(e.message); return; } // it waited long
      if (job === line.id) tell(line);
    },
    working: () => view?.phase === "working",
    /** Someone signed in or out, opened another organization or picked another model. What is said from then on is for that one. */
    look() {
      if (!here()) { stop(); end(); } else if (!view && helper?.payer && helper.payer !== payer()) end(); else if (view?.phase === "listening" && job && helper.payer !== payer()) { tell({ do: "stop" }); void listen(); }
      if (Boolean(state()) !== offered) { offered = !offered; on(state()); }
    },
    /** The app quits. */
    close() { stop(); clearTimeout(ending); end(); },
  };
}

module.exports = { createMacControl, namesOf };
