// The person's lessons in their account, so that they are in the web app and on their other Macs too, and the links that pass one on. The files
// (../lessons.cjs) stay this Mac's own and are whole without any of this: signed out, out of reach, or with a server that knows no lessons.
//
// What was last the same on both sides is in one file, { lessons: [{ of, id, key, at, sent, token }], added: [{ token, id, was }] }:
//
//   of       the server and the person whose account it is in. In another one it is not put, unless they share it there themself
//   id       of the lesson here; null once it was deleted in the app, until the server has heard of it
//   key      names it on the server
//   at       when the server last changed it, by the server's clock. Missing: nobody knows yet whether the server took it
//   sent     a mark of its text then. Another one is made of the file: it was changed here, by the person, by a mate or outside of the app
//   token    what its link ends with, while it is shared
//   added    those that came from somebody's link, and `was`: a mark of how it came, by which one that was written in is known
//
// `meet` brings the two together. What changed on one side goes to the other, and what was deleted there is put aside here. What changed on both is
// kept twice. Where anything is in doubt both stay: no list, an empty one, or one of somebody else never takes a file away, and a file that is merely
// gone takes nothing from the account: it got another name, or it comes back. Whatever is sent says which text it was made from (`base`), and the
// server refuses it when another one stands there by now.

const crypto = require("node:crypto");
const fs = require("node:fs");
const { TOKEN } = require("./lesson-links.cjs");
const { readLesson, lessonFile, line, SAMPLE } = require("../lessons.cjs");
const { writeFile } = require("../store.cjs");

const KEY = /^[A-Za-z0-9-]{8,64}$/;
const WAIT = 15_000; // for one answer
const LOOK = 10_000, AGAIN = 300; // for a lesson that is to be opened and is not here yet
const NOT_SHARED = "The lesson could not be shared. Try again.", BOTH = "This lesson was changed somewhere else too, so both are in your Library now.";
const TRIES = 3; // for a lesson that is changed somewhere else again and again

const named = (v) => typeof v === "string", array = (v) => (Array.isArray(v) ? v : []);
const mark = (file) => crypto.createHash("sha256").update(file).digest("hex"), markOf = (lesson) => mark(lessonFile(lesson));
const UNTOUCHED = mark(SAMPLE);
const overtaken = (e) => e.code === "lesson_changed";

/**
 *   file      what is kept
 *   lessons   () => the lessons on this Mac (../lessons.cjs)
 *   links     lesson-links.cjs
 *   whose     () => { server, person } who is signed in, or was last; null for nobody
 *   ask       (kind, name, args, otherwise) asks the server. What it throws says `far` when there is no connection, which is then said as `far`
 *   changed   () another lesson is here, or another one is shared, than the window knows of
 *   tell      (words) for the person: a lesson that cannot go over, each only once
 */
function createCloudLessons({ file, lessons, links, whose, signedIn, appUrl, ask, far, changed = () => {}, tell = () => {}, wait = WAIT, look = LOOK, again = AGAIN }) {
  let kept = null, last = Promise.resolve(), next = null, writing = false, held = false;
  const said = new Set(), unfit = new Map(); // what the person was told, and the lessons of the account this Mac cannot teach: by key, when they were written and why
  const once = (words) => { if (!said.has(words)) { said.add(words); tell(words); } };
  function know() {
    if (kept) return kept;
    let text; try { text = fs.readFileSync(file, "utf8"); } catch { return (kept = { lessons: [], added: [] }); } // none yet
    try {
      const was = JSON.parse(text);
      kept = {
        lessons: array(was.lessons).filter((r) => named(r?.of) && (r.id === null || named(r.id)) && KEY.test(r.key)).map(({ of, id, key, at, sent, token }) => ({ of, id, key, ...(Number.isFinite(at) && named(sent) && { at, sent }), ...(TOKEN.test(token) && { token }) })),
        added: array(was.added).filter((r) => TOKEN.test(r?.token) && named(r.id) && named(r.was)).map(({ token, id, was: came }) => ({ token, id, was: came })),
      };
    } catch { kept = { lessons: [], added: [] }; try { fs.renameSync(file, `${file}.unreadable-${Date.now()}`); } catch { /* it is written over */ } }
    return kept;
  }
  const rows = () => know().lessons, save = () => writeFile(file, JSON.stringify(know(), null, 2));
  const drop = (row) => { know().lessons = rows().filter((r) => r !== row); save(); };
  const account = () => { const w = whose(); return w ? `${w.server} ${w.person}` : null; };
  const find = (id) => { const of = account(); return rows().find((r) => r.of === of && r.id === id); };
  /** One after the other, so that what the server said before a change is not taken for what came of it. */
  const inTurn = (work) => { const turn = last.then(work); last = turn.catch(() => {}); return turn; };
  /** As it is here, or null for one that cannot be read, is too long, or is gone. */
  const draft = (id) => { try { return lessons().draft(id); } catch { return null; } };
  /** Written by this file, which then knows of it already. */
  function put(lesson) { writing = true; try { return lessons().put(lesson); } finally { writing = false; } }

  /** What is asked as the line goes down is answered once it is back, which nobody waits for. And no answer counts for somebody else than it was asked for. */
  async function call(of, ...what) {
    const still = () => { if (held || account() !== of) throw Object.assign(new Error(far), { far: true }); };
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(far), { far: true })), wait); timer.unref?.(); });
    still();
    try { const said = await Promise.race([ask(...what), late]); still(); return said; } finally { clearTimeout(timer); }
  }

  /** Those here that nothing is known of. */
  const loose = () => lessons().list().filter((l) => !rows().some((r) => r.id === l.id)).map((l) => ({ id: l.id, lesson: draft(l.id) })).filter((l) => l.lesson);

  // `push`, `join` and `settle` give whether the files are others now, and "both" when a lesson of the person's became two.

  async function push(row, tries = TRIES) {
    const text = draft(row.id);
    if (!text) return false;
    try {
      const { updatedAt } = await call(row.of, "mutation", "lessons.save", { key: row.key, ...text, base: row.at ?? null }, "The lesson could not be saved in your account.");
      Object.assign(row, { at: updatedAt, sent: markOf(text) });
      save();
      return false;
    } catch (e) {
      if (overtaken(e) && tries > 0) return await join(row, tries - 1);
      if (!e.far) { e.told = true; once(`Saved on this Mac. ${e.message}`); }
      throw e;
    }
  }
  /** The server's text of one, {} when it is none this Mac could teach, or null when it is gone by now. */
  async function fetched(of, key) {
    const found = await call(of, "query", "lessons.get", { key });
    if (!found) return null;
    let lesson; try { lesson = readLesson(found); } catch (e) {
      const why = `The lesson "${line(found.title)}" in your account cannot be used on this Mac. ${e.message}`;
      unfit.set(key, { at: found.updatedAt, why });
      once(why);
      return {};
    }
    unfit.delete(key);
    return { lesson, at: found.updatedAt, mark: markOf(lesson) };
  }
  const isUnfit = (l) => unfit.get(l.key)?.at === l.updatedAt;

  /** The server has another text than the one that is known. */
  async function join(row, tries = TRIES) {
    const found = await fetched(row.of, row.key), now = draft(row.id); // read after the answer: it may have been written in meanwhile
    if (!now) return false;
    if (!found) { delete row.at; delete row.sent; return await push(row, tries); } // deleted there, and written in here: it stays
    if (!found.lesson) return false;
    const mine = markOf(now), was = row.sent, other = found.mark !== mine && found.mark !== was, both = other && mine !== was;
    if (both) put(now); // this one stays too, as a lesson of its own
    if (other) put({ ...found.lesson, id: row.id });
    Object.assign(row, { at: found.at, sent: found.mark });
    save();
    return other ? (both ? "both" : true) : mine !== found.mark ? await push(row, tries) : false;
  }

  /** One that both sides know, or knew. `there`: as the server lists it. `some`: it lists any at all. */
  async function settle(row, there, some) {
    let here = row.id !== null && lessons().has(row.id), renamed = false;
    if (row.id !== null && !here) {
      const same = row.sent && loose().find((l) => markOf(l.lesson) === row.sent);
      if (same) { row.id = same.id; save(); here = renamed = true; }
    }
    if (!there) {
      if (!here) { drop(row); return false; }
      if (row.at === undefined) return await push(row);
      const now = draft(row.id);
      if (!now) { drop(row); return false; }
      if (markOf(now) !== row.sent) { delete row.at; return await push(row); }
      if (!some) return renamed;
      lessons().putAside(row.id);
      drop(row);
      return true;
    }
    const moved = there.updatedAt !== row.at;
    if (moved && isUnfit(there)) return renamed;
    if (!here) {
      const deleted = row.id === null, found = moved || !deleted ? await fetched(row.of, row.key) : null;
      if (found ? !found.lesson : moved || !deleted) return false;
      if (found && (!deleted || found.mark !== row.sent)) { Object.assign(row, { id: put({ ...found.lesson, name: row.id }), at: found.at, sent: found.mark }); save(); return true; }
      await call(row.of, "mutation", "lessons.remove", { key: row.key });
      drop(row);
      return false;
    }
    if (moved) return (await join(row)) || renamed;
    const now = draft(row.id);
    return (now && markOf(now) !== row.sent && (await push(row))) || renamed;
  }

  /** Brings both sides together, as far as the server can be reached. Never fails: gives what was in the way, or null. */
  async function meet() {
    const of = account();
    if (!of || !signedIn() || held) return null;
    let why = null, news = false;
    /** What is refused for one lesson is no reason to leave the others. False: the server is out of reach. */
    const each = async (work) => { try { if (await work()) news = true; return true; } catch (e) { why ??= e; return !e.far; } };
    try {
      const list = await call(of, "query", "lessons.list", {});
      if (!Array.isArray(list)) return null;
      lessons().list(); // or there is no folder to compare with
      const there = new Map(list.map((l) => [l.key, l]));
      for (const row of rows().filter((r) => r.of === of)) {
        const its = there.get(row.key), token = its?.token ?? undefined;
        if (row.token !== token) { if (token) row.token = token; else delete row.token; news = true; }
        if (!(await each(() => settle(row, its, list.length > 0)))) return why;
      }
      // Of the web app, of another Mac, or from before what this file keeps was lost: then the same text is here already.
      for (const l of list) if (KEY.test(l.key) && !isUnfit(l) && !rows().some((r) => r.of === of && r.key === l.key) && !(await each(async () => {
        const found = await fetched(of, l.key);
        if (!found?.lesson) return false;
        const same = loose().find((x) => markOf(x.lesson) === found.mark);
        rows().push({ of, id: same ? same.id : put(found.lesson), key: l.key, at: found.at, sent: found.mark, ...(l.token && { token: l.token }) });
        save();
        return !same || Boolean(l.token);
      }))) return why;
      for (const { id, lesson } of loose()) if (markOf(lesson) !== UNTOUCHED && !(await each(async () => {
        // Kept before the server hears of it: should its answer be lost, it is still known whose account it may be in.
        const row = { of, id, key: crypto.randomUUID() };
        rows().push(row);
        save();
        try { return await push(row); } catch (e) { if (!e.far) drop(row); throw e; }
      }))) return why;
    } catch (e) { why ??= e; } finally { save(); if (news) changed(); }
    return why;
  }
  const soon = () => (next ??= inTurn(() => { next = null; return meet(); }));

  return {
    /** Something may be new, on either side. */
    look: () => void soon(),
    /** The ids of the shared lessons, as last known. */
    shared() { const of = account(); return rows().filter((r) => r.of === of && r.id !== null && r.token).map((r) => r.id); },
    /** Gives its link. One that is shared already is brought up to date and keeps it. */
    share: (id) => inTurn(async () => {
      const of = account(), at = appUrl();
      let text = lessons().draft(id), token, updatedAt; // or why it cannot be read
      if (!of || !signedIn()) throw new Error("Sign in to Mates Cloud first.");
      const had = find(id), row = had ?? { of, id, key: crypto.randomUUID() };
      if (!had) { rows().push(row); save(); }
      for (let tries = TRIES; !token; tries--) try {
        ({ token, updatedAt } = await call(of, "mutation", "shared.share", { key: row.key, ...text, base: row.at ?? null }, NOT_SHARED));
        if (!TOKEN.test(token)) throw new Error(NOT_SHARED);
      } catch (e) {
        if (!overtaken(e) || !tries) { if (!had && !e.far) drop(row); throw e; }
        const news = await join(row);
        if (news) changed();
        if (news === "both") { void soon(); throw new Error(`${BOTH} Share the one you mean.`); }
        text = lessons().draft(id);
      }
      Object.assign(row, { token, at: updatedAt, sent: markOf(text) });
      save();
      void soon();
      return `${at}/lesson/${token}`;
    }),
    stop: (id) => inTurn(async () => {
      const row = find(id);
      if (!row) return;
      await call(row.of, "mutation", "shared.stop", { key: row.key }, "The lesson is still shared. Try again.");
      delete row.token;
      save();
    }),
    /** It was written here. For one that is shared, fails with what to say when the server could not follow. It does so later. */
    async saved(id) {
      if (writing) return;
      const shared = Boolean(find(id)?.token), why = await soon(), row = find(id), now = draft(id);
      if (why?.told || !shared || !row?.token || !now || markOf(now) === row.sent) return;
      throw new Error(!signedIn() ? "Saved on this Mac. The shared lesson is updated once you sign in." : !why || why.far ? "Saved on this Mac. The shared lesson is updated once there is a connection." : `Saved on this Mac. ${why.message}`);
    },
    /** It was deleted in the app. Its name may be another lesson's tomorrow, so it is let go at once. */
    removed(id) {
      const had = rows().filter((r) => r.id === id), added = know().added.filter((r) => r.id !== id);
      if (!had.length && added.length === know().added.length) return;
      for (const row of had) row.id = null;
      know().added = added;
      save();
      void soon();
    },
    /** While the account is being deleted, nothing that goes there goes here. Once it is gone, its lessons are nobody's. */
    hold(on) { held = on; },
    forget() { const of = account(); know().lessons = rows().filter((r) => r.of !== of); save(); },
    /** The lesson here that the web app means by its key. One just written there is on its way. */
    async find(key) {
      for (const end = Date.now() + look; ;) {
        const of = account(), row = rows().find((r) => r.of === of && r.key === key && r.id !== null && lessons().has(r.id));
        if (row) return row.id;
        if (!signedIn()) throw new Error("Sign in to open this lesson.");
        const why = await soon();
        if (rows().some((r) => r.of === account() && r.key === key && r.id !== null)) continue;
        if (unfit.has(key)) throw new Error(unfit.get(key).why);
        if (Date.now() >= end) throw new Error(why?.far ? far : "This lesson is not in your account.");
        await new Promise((r) => setTimeout(r, again));
      }
    },
    /** Puts what a link led to into the Library and gives its id. One that came from the same link, and that nobody wrote in since, takes the newest text. */
    add(link, found) {
      const token = links.tokenOf(link), lesson = readLesson(found);
      const own = rows().find((r) => r.token === token && r.id !== null && draft(r.id));
      if (own) return own.id; // the person's own link: what it was made from is here
      const had = know().added.find((r) => r.token === token), there = had && draft(had.id);
      const id = lessons().put({ ...lesson, ...(there && markOf(there) === had.was && { id: had.id }) });
      know().added = [...know().added.filter((r) => r.token !== token && r.id !== id), { token, id, was: markOf(lesson) }];
      save();
      return id;
    },
  };
}

module.exports = { createCloudLessons };
