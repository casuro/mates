// A mate with two sides: one on this Mac, one in Mates Cloud, and one row, one chat and one name for both. This stands
// between backends.cjs and the two homes. While Casuro is out of reach, this Mac answers for a mate whose pick is Casuro (`standing`), and what is
// said here is copied there as soon as it can be (`copy`). The window knows a mate by the id of the side it was born on, and the homes
// know nothing of each other. A dynamic mate with one side and none to come has nothing here and takes the way it always did.
//
// What is kept of each (pairs.json, on this computer only):
//
//   id           the one the window knows
//   mac, cloud   its sides' own ids; null for one that is not there
//   org, by      the organization its cloud side is in, and whose it is: { server, person }
//   active       the side its owner picked. While that is Casuro and it is out of reach, this Mac answers and this stays
//   pick         { home, agent?, model?, effort?, fast?, approval? }: a side picked and not made yet. It is made when the first message is sent
//   copied       { to }: up to which item what was said here is in Casuro; null: none is known to be. Missing: none was ever sent there.
//   noted        [before, last]: the ids under which its notes were last copied there; missing: never
//   told         { cloud? }: up to which item of this Mac's a message to Casuro told it, packed in or copied ahead of it; a number is a moment, from
//                before that. { claude?, codex?, mac? }: from before engine.cjs kept that of its agents (`heard`)
//   stood        its owner let this Mac answer though Casuro was in the middle of something, until that is back
//   clientId     the id its side in the cloud is asked for with, where that is not its own: one removed there is never made again under the same
//   on           what answered last, as in "Now on Claude Code"
//   host         "mac" or "cloud": it runs nowhere else (`Mate.host`). Missing: "dynamic"
//   due          a dynamic one made on this Mac: its side in the cloud is to be made at the next chance, without a message. { org, by } of who
//                was signed in then, whose alone it may become; true: nobody was
//   making       { org, by, who, before }: the cloud was asked for a side and has not answered. Where the app is closed in between, that
//                side is known by its `clientId`; on a server that keeps none, by this: as `who`, and not among the mates there were `before`
//   silent       its cloud side was made ahead, and nothing is known to have been said there
//   coming       a new mate of the cloud alone, which has no id yet: `id` is a stand-in until the cloud has answered
//   ended        its owner pressed Remove here, and not all of it is gone yet: out of reach, or still being made. The window sees nothing
//                of it any more, and what is left goes at the next chance
//   same         { mac, cloud }: name, job, face, own avatar, voice and approval mode of each side when both last agreed
//
//   mac, cloud   the two homes, as backends.cjs has them; `inCloud()` is the cloud's state, whatever happens there
//                of the cloud's, some may be missing: keepsMac, copyUp, fromMacs (copies) and open (what it is in the middle of)
//                of this Mac's, `adopt` may be missing: what a mate of the cloud alone had here goes to its new side
//   back         how long Casuro has to be in reach again before it answers
//   keep         { read() => list, write(list) }
//   send         (channel, ...args) to the window; `changed`: there is something new to say in `State`
//   through      (home, channel) => the home's function for a call of the window
//   tell         (id, what, signal) => what a side is told of what it does not know (summaries.cjs); `forget(id)`: the mate is gone

const crypto = require("node:crypto");
const { merge, uncovered, handover } = require("./same-chat.cjs");
const { answered } = require("./cloud/replies.cjs");
const { within } = require("./activity.cjs");

const HOMES = ["mac", "cloud"], NAMES = { claude: "Claude Code", codex: "Codex" };
const COMMON = ["name", "job", "face", "avatar", "voice", "approval"], CHOICE = ["agent", "model", "effort", "fast"], HOW = ["model", "effort", "fast"];
const STATUS = ["idle", "waiting", "working"];
const HOSTS = ["dynamic", ...HOMES];
const ONLY = { mac: "This mate runs only on this Mac. Change its host first.", cloud: "This mate runs only in Mates Cloud. Change its host first." };
const FIRST_READ = 1500, CATCH_UP = 3000, READ_ALL = 15_000, AGAIN = 60_000, SELDOM = 60 * 60_000, OPEN = 4;
const BACK = 10_000, CONNECTING = 4000;
const ON_MAC = ["known", "forget", "notes", "saveNotes", "openFiles", "browser.show", "browser.go", "browser.page"];
const pickOf = (from, keys) => Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));
const other = (home) => (home === "mac" ? "cloud" : "mac");
const busy = (row) => Boolean(row && row.status !== "idle");
const hostOf = (r) => r.host ?? "dynamic";
const allows = (host, home) => host === "dynamic" || host === home;
const flat = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
/** Whether a mate of the cloud is as the one that was asked for: a face has no colour there. */
const alike = (a, b) => flat(a.name) === flat(b.name) && flat(a.job) === flat(b.job) && String(a.face).split(":")[0] === String(b.face).split(":")[0];
const ALLOWED = /^You said (yes|always|no): /; // what its owner answered when it asked for leave (engine.cjs)
const isWords = (i) => i.kind === "user" || i.kind === "mate";
const samePerson = (a, b) => Boolean(a && b && a.server === b.server && a.person === b.person);
const nobody = () => new Error("There is no such mate.");

function createPairs({ mac, cloud, inCloud, keep, send, changed = () => {}, now = Date.now, through, tell = async (_id, what) => handover(what), forget = () => {}, back = BACK }) {
  let list = keep.read();
  const save = () => keep.write(list.map(({ leaving, ...r }) => r)); // `leaving` is of this run only
  const homes = { mac, cloud };
  const byId = (id) => list.find((r) => r.id === id), bySide = (home, id) => list.find((r) => r[home] === id);
  const drop = (r) => { list = list.filter((x) => x !== r); save(); if (!mac.has(r.id)) forget(r.id); };

  // ---- its sides ----

  /** Each side as its home lists it now. The cloud's is missing while signed out or in another organization. */
  const rowsOf = (r, m, c) => ({ mac: r.mac ? (m ?? mac.state().mates).find((x) => x.id === r.mac) : undefined, cloud: r.cloud ? (c ?? inCloud().mates).find((x) => x.id === r.cloud) : undefined });
  /** Nothing comes from the cloud now, and its part is as last seen. */
  const isOver = () => !["ready", "connecting"].includes(inCloud().link);

  // Casuro out of reach: for how long it is back, by mate. One that is not here has it in reach.
  const outs = new Map(); // id -> { since: when it was back, or null; held }
  const drafts = new Set(), goingOut = new Map(); // ids with words in the box, and how many messages are on their way to a side
  const soon = (ms) => setTimeout(changed, ms + 50).unref?.();
  const openIn = (r) => { try { return (r.cloud && cloud.open?.(r.cloud)) || null; } catch { return null; } };
  /**
   * For a mate whose pick is Casuro, while that is out of reach: "mac" when this Mac answers, "held" when Casuro was in the middle of something,
   * and null when the pick stands, as also where nobody here could answer.
   */
  function standing(r, rows = rowsOf(r)) {
    if ((r.pick?.home ?? r.active) !== "cloud" || hostOf(r) !== "dynamic" || !rows.mac || rows.mac.problem) { outs.delete(r.id); return null; }
    const c = inCloud(), at = c.link, there = !r.cloud || rows.cloud;
    linkIs(c);
    let out = outs.get(r.id);
    const home = () => { outs.delete(r.id); if (r.stood) { delete r.stood; save(); } return null; };
    if (at === "ready" && there) {
      if (!out) return home();
      if (out.since === null) { out.since = now(); if (back) soon(back); }
      if (out.held || (Math.abs(now() - out.since) >= back && !busy(rows.mac) && !drafts.has(r.id) && !goingOut.has(r.id))) return home();
    } else if (at === "connecting" && there && !out && Math.abs(now() - linkAt) < CONNECTING) return null;
    else { if (!out) outs.set(r.id, (out = {})); out.since = null; }
    if (mac.ready?.(rows.mac.agent) === false) return null;
    if (out.since === null) out.held = !r.stood && openIn(r) === "job";
    return out.held ? "held" : "mac";
  }
  /** The side that answers, of those that are there. */
  const activeOf = (r, rows = rowsOf(r)) => (standing(r, rows) === "mac" ? "mac" : rows[r.active] ? r.active : other(r.active));
  /** One born in the cloud goes when the cloud does, unless it runs only on this Mac by now. */
  const visible = (r, rows = rowsOf(r)) => !(r.ended && !r.leaving) && Boolean(r.id === r.cloud && !(r.host === "mac" && rows.mac) ? rows.cloud : rows.mac || rows.cloud);
  /** The pick there is. Where the only side that is there may not answer, as when a mate of the cloud alone is signed out, that is the cloud. */
  const pickIn = (r, real, rows) => { const s = standing(r, rows); return s === "mac" ? null : r.pick ?? (s === "held" && real !== "cloud" ? { home: "cloud" } : allows(hostOf(r), real) ? null : r.host === "cloud" && !r.cloud ? picked(r, "cloud", {}) : { home: r.host }); };
  const homeIn = (r, real, rows) => pickIn(r, real, rows)?.home ?? real;
  const labelOf = (home, agent) => (home === "cloud" ? "Mates" : NAMES[agent]);

  /** A side that was asked for and is in the cloud's list already: until it is this mate's, it must not show as one of its own. */
  const isAsked = (r, row) => Boolean(r.making && row && !bySide("cloud", row.id) && ("clientId" in row ? row.clientId === clientOf(r) : !r.making.before.includes(row.id) && alike(row, r.making.who)));
  const clientOf = (r) => r.clientId ?? r.mac ?? r.id, another = (id) => `${id}-${crypto.randomUUID()}`;
  /** Whether the server keeps copies of what is said on a Mac, and mates by the id they are asked for with. */
  const keeps = (id) => Boolean(id && cloud.keepsMac?.(id));
  const unborn = (row) => list.some((r) => isAsked(r, row));
  const unbornId = (id) => list.some((r) => r.making) && unborn(inCloud().mates.find((m) => m.id === id));

  const entry = (id, born, more) => ({ id, mac: null, cloud: null, [born]: id, org: born === "cloud" ? inCloud().account?.workspaceId ?? null : null, by: born === "cloud" ? cloud.whose?.() ?? null : null, active: born, pick: null, told: {}, on: null, same: null, ...more });
  /** Kept while there is something to know: a host, two sides, one to come, a pick, or a side whose own id is not the window's. */
  function tidy(r) {
    if (!r.host && !r.due && !r.making && !r.pick && !(r.mac && r.cloud) && (r.mac || r.cloud) === r.id) drop(r); else save();
  }

  // One change or message at a time for each mate: two quick ones must not make a side twice, or arrive in another order.
  const lines = new Map();
  function inLine(id, act) {
    const turn = (lines.get(id) || Promise.resolve()).then(act), after = turn.catch(() => {});
    lines.set(id, after);
    void after.then(() => { if (lines.get(id) === after) lines.delete(id); });
    return turn;
  }

  // ---- what changed without the window ----

  const wasThere = new Map(); // id -> whether its cloud side was there
  /** An open chat is drawn anew. */
  const redraw = (r) => setImmediate(() => void chat(r).then((items) => { send("on:cleared", r.id); for (const i of items) send("on:item", r.id, i); }).catch(() => {}));

  // A side in the cloud that is made or taken away with nobody waiting for it: one at a time, and never in the way of this Mac.
  const making = new Map(); // id -> the asking under way
  const later = new Map(); // id -> { at, wait }: not tried again before
  let quietly = false, link = null, linkAt = now();
  function aside(r, act) {
    quietly = true;
    void (async () => act())().then(() => later.delete(r.id), (e) => {
      const wait = Math.min((later.get(r.id)?.wait ?? AGAIN / 2) * 2, SELDOM);
      later.set(r.id, { at: now() + wait, wait });
      setTimeout(changed, wait + 100).unref?.();
      console.error(`[mates] the Mates side of ${r.id} has to wait: ${e.message}`);
    }).finally(() => { quietly = false; changed(); });
  }
  /** Before anything is decided by it. What failed before may work now. */
  function linkIs(c) {
    if (c.link === link) return;
    link = c.link; linkAt = now(); later.clear(); notNow.clear(); followed.clear();
    if (link === "connecting") soon(CONNECTING);
  }
  function catchUp(c) {
    if (quietly) return;
    const may = (r) => !r.leaving && !making.has(r.id) && !(later.get(r.id)?.at > now());
    const cut = list.find((r) => r.ended && r.mac && may(r)); // the app was closed in the middle of removing it
    if (cut) return aside(cut, async () => { if (mac.has(cut.mac)) await mac.remove(cut.mac); left(cut); });
    if (link !== "ready" || !c.account?.workspaceId) return;
    // In whichever organization is open. Whose it is is not known of one from before that was kept: then only its person's own list can say so.
    const gone = list.find((r) => r.ended && !r.mac && r.cloud && may(r) && (r.by ? samePerson(r.by, cloud.whose?.()) : rowsOf(r).cloud));
    if (gone) return aside(gone, async () => { await cloud.end(gone.cloud); drop(gone); });
    const theirs = ({ due }) => due === true || (due.org === c.account.workspaceId && samePerson(due.by, cloud.whose?.()));
    const next = list.find((r) => r.due && theirs(r) && r.mac && !r.cloud && !r.making && may(r) && rowsOf(r).mac && !rowsOf(r).mac.problem);
    if (next) aside(next, () => ask(next, rowsOf(next).mac));
  }

  /** For a dynamic mate without a side in the cloud: it becomes whose sign-in there is now, or else the next one's. */
  const dueNow = () => { const { account } = inCloud(), by = cloud.whose?.() ?? null; return account?.workspaceId && by ? { org: account.workspaceId, by } : true; };
  /** The cloud side is there. What was changed here since it was asked for goes there with the next look (`agree`). */
  function arrived(r, id) {
    const row = inCloud().mates.find((x) => x.id === id);
    Object.assign(r, { cloud: id, org: r.making.org, by: r.making.by, silent: true, same: row ? { mac: r.making.who, cloud: pickOf(row, COMMON) } : null });
    if (r.coming) { r.id = id; r.same = null; delete r.coming; delete r.silent; }
    delete r.making;
    delete r.due;
    save();
  }
  /** What became of an asking that was cut short, or failed: the server's own list says. */
  function settle(r, c = inCloud()) {
    if (!r.making || making.has(r.id) || c.account?.workspaceId !== r.making.org || (r.making.by && !samePerson(r.making.by, cloud.whose?.()))) return;
    const row = c.mates.find((x) => isAsked(r, x));
    if (row) arrived(r, row.id); else if (c.link === "ready") { delete r.making; if (r.coming) drop(r); else save(); }
  }
  /** Asks the cloud for a side of this mate, which is `row` here. */
  function ask(r, row, more = {}) {
    const c = inCloud(), { id } = r, who = pickOf(row, COMMON), { approval, ...rest } = { ...who, ...more };
    r.making = { org: c.account?.workspaceId ?? null, by: cloud.whose?.() ?? null, who, before: c.mates.map((x) => x.id) };
    save();
    const asked = (async () => {
      try { arrived(r, await cloud.create({ ...rest, ...(approval && c.can.approvals?.length ? { approval } : {}), clientId: clientOf(r) })); } catch (e) {
        // Made, removed on the web, and this Mac had not heard of either: it does not come back by itself, only by another pick.
        if (/was removed/.test(e.message)) { r.clientId = another(id); delete r.due; delete r.making; save(); }
        throw e;
      }
    })().finally(() => making.delete(id));
    making.set(id, asked);
    return asked;
  }

  /** Removed on the web, or on another computer. Somebody else's list says nothing of it. */
  const isGone = (r) => Boolean(r.cloud && (!r.by || samePerson(r.by, cloud.whose?.())) && cloud.gone?.(r.cloud, r.org));
  /** Nothing of it is on this Mac any more. */
  function left(r) {
    if (!r.cloud && !r.making) return drop(r);
    Object.assign(r, { mac: null, pick: null });
    delete r.due;
    save();
  }

  /** Before every `State`. */
  function check() {
    const m = mac.state().mates, c = inCloud();
    linkIs(c);
    for (const r of [...list]) {
      if (r.leaving) continue;
      settle(r, c);
      if (r.ended) { if (!r.mac && !r.making && (!r.cloud || (r.by && isGone(r)))) drop(r); continue; }
      if (r.mac && !mac.has(r.mac)) { drop(r); continue; }
      if (isGone(r)) {
        Object.assign(r, { cloud: null, org: null, by: null, active: "mac", told: {}, same: null, clientId: another(r.id) });
        delete r.silent; delete r.copied; delete r.noted; delete r.stood;
        wasThere.delete(r.id);
        if (!r.mac) { drop(r); continue; }
        tidy(r);
        redraw(r);
        continue;
      }
      if (r.cloud && !r.by && cloud.whose?.() && c.mates.some((x) => x.id === r.cloud)) { r.by = cloud.whose(); save(); } // from before it was kept
      if (!r.mac || !r.cloud) continue;
      const rows = rowsOf(r, m, c.mates), there = Boolean(rows.cloud), was = wasThere.get(r.id);
      wasThere.set(r.id, there);
      if (was !== undefined && was !== there && visible(r, rows)) redraw(r);
      if (there) reveal(r);
      if (c.link === "ready" && there && !followed.has(r.id)) { followed.add(r.id); others(r); } // from here on what comes is heard
      if (c.link === "ready" && there && !rows.mac?.problem) { agree(r, rows); if (!busy(rows.mac) && !level.has(r.id) && !copying.has(r.id) && !(notNow.get(r.id) > now())) void copy(r).catch(() => {}); }
    }
    catchUp(c);
  }

  // ---- what was said here, in Casuro too ----

  const followed = new Set(); // ids whose words on other Macs were asked for since the connection last changed
  const level = new Set(); // ids of which all is copied, until something is said again
  const notNow = new Map(); // id -> not tried again before, by itself
  const copying = new Map(); // id -> the copying under way
  // Only what is of the person its side in the cloud belongs to ever goes there, copied or packed in a message.
  const ownerOf = (r) => (r.by ?? cloud.whose?.())?.person;
  const isOwners = (r) => { const owner = ownerOf(r); return (i) => !i.by || i.by === owner; };
  /** Its notes: nobody else was signed in when they were changed. */
  const areOwners = (r) => { const owner = ownerOf(r); return (mac.notesBy?.(r.mac) ?? []).every((p) => p === owner); };
  /**
   * What is not copied yet, in the order of the chat, and up to where it goes. What still waits comes later, at the end. What another person said
   * here, or was told, stays here; what was said with nobody signed in is its owner's. Where the last one copied is gone, it was among the oldest
   * and the server skips what it has.
   */
  /** The last of these a message to Casuro told it: what goes up from there and before is `known`, and not told again. */
  const toldTo = ({ told: { cloud: to } }, all) => (typeof to === "number" ? all.findLastIndex((i) => i.at <= to) : all.findIndex((i) => i.id === to));
  /** The mate's first words after it made its copy to share ready, which its steps, never copied, say. */
  function sharesIn(all) {
    const found = new Set();
    let ready = false;
    for (const i of all) {
      if (i.kind === "step" && i.share) ready = true;
      else if (i.kind === "user") ready = false;
      else if (i.kind === "mate" && ready && !i.event && String(i.text).trim()) { found.add(i); ready = false; }
    }
    return found;
  }
  function uncopied(r) {
    const all = macPart(r).filter((i) => !i.queued), { to } = r.copied ?? { to: null }, mine = isOwners(r), last = toldTo(r, all), ready = sharesIn(all);
    const items = all.flatMap((i, n) => (((isWords(i) && !i.event) || (i.kind === "note" && ALLOWED.test(i.text))) && String(i.text).trim() && mine(i) ? [{ n, itemId: i.id, at: i.at, ...(i.kind === "note" ? { role: "user", kind: "event" } : { role: i.kind }), text: i.routine ? `Routine "${flat(i.routine)}": ${i.text}` : i.text, ...(n <= last ? { known: true } : {}), ...(ready.has(i) ? { share: true } : {}) }] : []));
    const from = all.findIndex((i) => i.id === to);
    return { items: items.filter((i) => i.n > from).map(({ n, ...i }) => i), to: all.at(-1)?.id ?? null };
  }
  /**
   * Its notes, where they changed since they were last copied, or null. Not once another person was signed in while they were changed. The id is of
   * the words and of the copy before, so asked again it is the same, and notes that are as they were once before are still news.
   */
  function newNotes(r) {
    const text = String(mac.notes(r.mac) || "").trim();
    if ((!text && !r.noted) || !areOwners(r)) return null;
    const idFor = (before) => `notes-${crypto.createHash("sha256").update(`${before}\n${text}`).digest("hex").slice(0, 32)}`, [before = ""] = r.noted ?? [];
    return r.noted && r.noted[1] === idFor(before) ? null : { itemId: idFor(r.noted?.[1] ?? ""), at: now(), role: "mate", kind: "notes", text: text || "There are no notes any more." };
  }
  async function copyNotes(r) {
    const { cloud: id } = r, notes = newNotes(r);
    if (!notes) return;
    await cloud.copyUp(id, [notes]);
    if (r.cloud === id) { r.noted = [r.noted?.[1] ?? "", notes.itemId]; save(); }
  }
  async function copyNow(r) {
    if (!r.mac || !r.cloud || r.ended || !allows(hostOf(r), "cloud") || !keeps(r.cloud)) return;
    await copyNotes(r);
    if (!r.cloud || r.ended) return;
    const { cloud: id, copied } = r;
    r.copied ??= { to: null };
    const { items, to } = uncopied(r);
    if (items.length) {
      if (!copied) save(); // before the first can be there: from here on this chat is not only on this Mac
      await cloud.copyUp(id, items);
    } else if (!copied) { delete r.copied; if (!newNotes(r)) level.add(r.id); return; }
    if (r.cloud !== id || !r.copied) return;
    if (r.copied.to !== to) { r.copied = { to }; save(); }
    if (uncopied(r).items.length || newNotes(r)) await copyNow(r); else level.add(r.id); // something was said meanwhile
  }
  /** One at a time for each mate. Whoever waits for it, as a message to Casuro does (`beforeSend`), gets what was said until now copied, or an error. */
  function copy(r) {
    const go = (copying.get(r.id) ?? Promise.resolve()).catch(() => {}).then(() => copyNow(r));
    copying.set(r.id, go);
    go.then(() => notNow.delete(r.id), (e) => { notNow.set(r.id, now() + AGAIN); soon(AGAIN); console.error(`[mates] what was said to ${r.id} here could not be copied yet: ${e.message}`); })
      .finally(() => { if (copying.get(r.id) === go) copying.delete(r.id); });
    return go;
  }

  /** What a side has of it: a server may know no approval mode, no avatars or no voices. */
  const ours = (row, patch) => pickOf(patch, COMMON.filter((k) => !["approval", "avatar", "voice"].includes(k) || row[k] !== undefined));

  /** With another face each side lets go of the avatar, so the one it is to have is said along with it. */
  const looks = (keys) => (keys.includes("face") && !keys.includes("avatar") ? [...keys, "avatar"] : keys);
  /** A job that came by a link is somebody else's words, and its side here has to know it (prompt.cjs), until its owner writes another. */
  function theirs(r, c) {
    if (!c?.jobFromLink || r.linkJob === c.job) return;
    mac.update(r.mac, { linkJob: c.job });
    r.linkJob = c.job;
    save();
  }
  /** Name, job, face, avatar, voice and approval mode are one: what was changed on the web comes here, and what was changed here while the cloud was away goes there. */
  function agree(r, { mac: m, cloud: c }) {
    const set = (same) => { r.same = same; save(); };
    theirs(r, c);
    if (!r.same) return set({ mac: pickOf(m, COMMON), cloud: pickOf(c, COMMON) });
    // From before there were avatars: neither side had one. One this Mac's side has, and the cloud never heard of, goes there.
    r.same.mac.avatar ??= null;
    if (!m.avatar) r.same.cloud.avatar ??= null;
    // One the cloud did not have before, as after an update of the server, is not a change made there.
    const both = COMMON.filter((k) => c[k] !== undefined), added = both.filter((k) => r.same.cloud[k] === undefined);
    const there = both.filter((k) => !added.includes(k) && c[k] !== r.same.cloud[k]), here = both.filter((k) => m[k] !== r.same.mac[k] || (added.includes(k) && m[k] !== c[k]));
    if (there.length) {
      mac.update(r.mac, pickOf(c, looks(there)));
      // What was changed here alone still has to go there: left out, it is the next look's `here`.
      set({ mac: pickOf(rowsOf(r).mac, COMMON.filter((k) => there.includes(k) || !here.includes(k))), cloud: pickOf(c, COMMON) });
    } else if (here.length && !(r.tryAt > now())) {
      const had = r.same;
      set({ mac: pickOf(m, COMMON), cloud: { ...had.cloud, ...pickOf(c, added) } });
      void (async () => cloud.update(r.cloud, ours(c, pickOf(m, looks(here)))))().catch(() => { r.tryAt = now() + AGAIN; set(had); });
    }
  }

  // ---- State ----

  function fold(r, rows, cans) {
    const real = activeOf(r, rows), { mac: m, cloud: c } = rows, pick = pickIn(r, real, rows), stands = standing(r, rows);
    const busier = STATUS.indexOf(rows[other(real)]?.status) > STATUS.indexOf(rows[real].status) ? rows[other(real)] : rows[real];
    const can = { approvals: [], ...cans[real], ...rows[real].can }, row = { ...rows[real] };
    if (m && c && r.same) for (const k of ["name", "job", "face", "avatar", "voice"]) if (m[k] !== r.same.mac[k] && c[k] === r.same.cloud[k]) row[k] = m[k]; // changed here, and still on its way there
    if (m?.voice && c && c.voice === undefined) row.voice = m.voice; // a server that knows no voices
    if (m && c) Object.assign(can, { phone: Boolean(cans.cloud.phone), ...pickOf(cans.mac, ["notes", "files", "known"]), clearChat: Boolean(cans.mac.clearChat && (cans.cloud.clearChat || (r.silent && !r.copied))) });
    if (r.copied) can.clearChat = false;
    if (!allows(hostOf(r), real)) can.writeRoutines = Boolean(cans[r.host].writeRoutines); // a new one would be on the side that is
    if (pick) { // its choices are those of the side to come, its panels still those it has
      Object.assign(can, pickOf({ approvals: [], ...cans[pick.home] }, ["agents", "models", "approvals"]));
      for (const k of ["modelOff", "model", "effort", "fast", "approval", "context"]) delete row[k];
      Object.assign(row, can.approvals.length ? { approval: rows[real].approval ?? "ask" } : {}, pick);
    }
    return {
      ...row, id: r.id, home: pick?.home ?? real, ...(stands === "mac" ? { away: "cloud" } : stands ? { held: true } : {}), host: hostOf(r), sides: HOMES.filter((h) => rows[h]), removes: HOMES.filter((h) => r[h] || (h === "cloud" && r.making)), can,
      status: busier.status, doing: busier.doing ?? null, since: busier.since ?? null, unread: Boolean(m?.unread || c?.unread),
    };
  }

  /** Every mate as the window has it: `lists` and `cans` by home. */
  function mates(lists, cans) {
    return HOMES.flatMap((home) => lists[home].flatMap((row) => {
      const r = bySide(home, row.id);
      if (!r) return home === "cloud" && unborn(row) ? [] : [{ ...row, home, host: "dynamic", sides: [home], removes: [home], can: { approvals: [], ...cans[home], ...row.can } }];
      const rows = rowsOf(r, lists.mac, lists.cloud), place = rows.cloud && (r.id === r.cloud || !rows.mac) ? "cloud" : "mac"; // once, where it always was
      return visible(r, rows) && home === place ? [fold(r, rows, cans)] : [];
    }));
  }

  /** The id the window knows a home's mate by, or null for one it does not see now. */
  function idOf(home, id) {
    const r = bySide(home, id);
    if (!r) return home === "cloud" && unbornId(id) ? null : id;
    return visible(r) ? r.id : null;
  }
  /** Needs and rows of activity, of the mates the window sees. */
  const mapped = (home, rows) => rows.flatMap((x) => { const mateId = x.mateId && idOf(home, x.mateId); return mateId === null ? [] : [{ ...x, ...(mateId ? { mateId } : {}) }]; });

  // ---- the chat ----

  const NOTHING = { items: [], from: null };
  const cloudPart = (r) => { try { return rowsOf(r).cloud ? cloud.read(r.cloud) : NOTHING; } catch { return NOTHING; } };
  const macPart = (r) => (r.mac ? mac.chat(r.mac) : []);
  /** What was said on the person's other Macs, as far as it is known here. */
  const others = (r) => { try { const all = cloud.fromMacs?.(r.cloud); return all?.length && rowsOf(r).cloud ? all : []; } catch { return []; } };
  /** The cloud's part for the window: out of reach no more of it will come, so nothing of this Mac's waits for that. */
  const shownPart = (r) => { const part = cloudPart(r); return isOver() ? { ...part, from: null } : part; };
  const whole = (r) => { const { items, from } = shownPart(r); return merge({ mac: macPart(r), cloud: items, from, macs: others(r) }); };

  // What is given of a chat may leave out this Mac's older messages: the cloud's part was as last seen, or a page of it. They follow as
  // soon as more of it is read, whoever asked for that.
  const given = new Map(); // id -> the cloud's part as it was then, of the chats last opened that are not whole yet
  /** A mate of the cloud alone, of which nothing is known here: what was said to it on other Macs belongs in its chat too. */
  const alone = (id) => ({ id, mac: null, cloud: id, active: "cloud" });
  /** The chat as the window gets it. */
  function give(r) {
    const { items, from } = shownPart(r);
    given.delete(r.id);
    if (from !== null && items.length && (r.mac || others(r).length)) given.set(r.id, { items: items.slice(0, 1), from });
    if (given.size > OPEN) given.delete(given.keys().next().value);
    return whole(r);
  }
  function reveal(r) {
    const was = given.get(r.id);
    if (!was || !rowsOf(r).cloud) return;
    const part = shownPart(r);
    if (part.from !== null && part.from >= was.from) return;
    if (part.from === null) given.delete(r.id); else given.set(r.id, { items: part.items.slice(0, 1), from: part.from });
    for (const i of uncovered([...macPart(r), ...others(r)], was, part)) send("on:item", r.id, i);
  }
  async function chat(r) {
    if (!r.mac) { const items = await cloud.chat(r.cloud); return others(r).length ? give(r) : items; }
    if (!rowsOf(r).cloud) return give(r);
    // It is followed from here on. This Mac's part does not wait for a cloud that takes long, nor for one where there is likely nothing: what there is comes as news.
    const read = (async () => cloud.chat(r.cloud))();
    if (r.silent) read.then(() => { heardThere(r); }, () => {}); else await within(read, FIRST_READ, () => {});
    return give(r);
  }
  /** Whether anything was ever said on its cloud side, as far as this Mac has read it. */
  function heardThere(r) {
    if (r.silent && (cloudPart(r).items.some(isWords) || others(r).length)) { delete r.silent; save(); changed(); }
    return !r.silent;
  }
  async function older(r) {
    if (!rowsOf(r).cloud) return false;
    const more = await cloud.older(r.cloud);
    reveal(r);
    return more;
  }

  /** The cloud's part from `since` on, or all of it (null), with what was said on the web meanwhile. Where that takes too long, as far as it is known. */
  function cloudSince(r, since) {
    const known = () => { const { items, from } = cloudPart(r); return { items, all: from === null || (since !== null && from <= since) }; };
    if (r.silent && inCloud().link !== "ready") return { items: cloudPart(r).items, all: true }; // likely nothing, and nobody to ask
    return within((async () => cloud.whole(r.cloud, since))(), since === null && !r.silent ? READ_ALL : CATCH_UP, known);
  }

  /**
   * What an agent on this Mac does not know yet of the cloud's part and of other Macs', for its next turn (engine.cjs): { items, all, open, mark }, or null.
   * `mark` is where that ended the last time: { of, id, at, macs }. The cloud's part goes by its last item, or its moment where the app has that one under
   * another id by now; other Macs' come in any order, so each is remembered. Nothing unfinished is told, and the mark never passes it.
   */
  async function elsewhere(id, agent, mark) {
    const r = bySide("mac", id);
    if (!r?.cloud || !rowsOf(r).cloud) return null;
    const had = mark?.of === r.cloud ? mark : null, since = had ? had.at : mark === undefined ? r.told[agent] ?? r.told.mac ?? null : null;
    const { items, all } = await cloudSince(r, since), working = busy(rowsOf(r).cloud) || openIn(r) === "job";
    const waits = items.findIndex((i) => i.queued || i.sending), sure = waits < 0 ? items : items.slice(0, waits), at = had?.id ? sure.findIndex((i) => i.id === had.id) : -1;
    // At work, what it says after the last request may still grow; the request itself is there.
    const done = working ? sure.slice(0, sure.findLastIndex((i) => i.kind === "user" && !i.answer) + 1) : sure;
    const fresh = at >= 0 ? done.slice(at + 1) : done.filter((i) => since === null || i.at > since), last = fresh.at(-1);
    const heard = new Set(had?.macs), said = others(r).filter((i) => !heard.has(i.id));
    return {
      items: merge({ mac: [], cloud: fresh, from: null, macs: said }), all, open: working && fresh.some(isWords),
      mark: { of: r.cloud, id: last?.id ?? had?.id ?? null, at: last?.at ?? since, macs: [...heard, ...said.map((i) => i.id)] },
    };
  }

  /** The same for the cloud: this Mac's part, or null where there is none. Where nothing was ever said there, or not any more, as when the server lost the chat, it knows nothing. */
  function forCloud(r, empty = !r.cloud) {
    if (!r.mac) return null;
    const { name, agent } = rowsOf(r).mac ?? {}, all = macPart(r).filter((i) => !i.queued), first = empty || r.told.cloud === undefined;
    const last = first ? -1 : toldTo(r, all), own = all.filter(isOwners(r));
    return { ...(own.length < all.length ? { own: true } : {}), items: all.slice(last + 1).filter(isOwners(r)), first, name, agent, notes: first && areOwners(r) ? mac.notes(r.mac) : "" };
  }

  /** What whoever answers next would be told now (same-chat.cjs), or null for nothing. */
  async function untold(id) {
    const r = byId(id);
    if (!r) return mac.has(id) ? await mac.untold(id) : null;
    const rows = rowsOf(r), home = homeIn(r, activeOf(r, rows), rows);
    if (home === "cloud") return keeps(r.cloud) ? null : forCloud(r);
    if (r.mac) return await mac.untold(r.mac);
    const { agent } = r.pick, { items, all } = await cloudSince(r, null);
    return { items: merge({ mac: [], cloud: items, from: null, macs: others(r) }), first: true, begins: all, name: rows.cloud?.name, agent, lookup: true };
  }

  // ---- sending ----

  /** What a reply answers may stand in the other side's chat, where this side cannot look it up. */
  function replyFor(r, home, id) {
    if (!id) return {};
    if ((home === "mac" ? macPart(r) : cloudPart(r).items).some((i) => i.id === id)) return { replyTo: id };
    const to = whole(r).find((i) => i.id === id && (i.kind === "user" || i.kind === "mate"));
    return to ? { reply: { id, kind: to.kind, text: to.text } } : {};
  }

  async function make(r, home, row, pick) {
    const choice = pickOf(pick ?? {}, CHOICE), { approval: had, ...who } = pickOf(row, COMMON), approval = pick?.approval ?? had;
    if (home === "mac") {
      r.mac = mac.create({ ...who, ...choice });
      delete r.linkJob;
      theirs(r, rowsOf(r).cloud);
      if (r.cloud) try { mac.adopt?.(r.mac, r.cloud); } catch (e) {
        console.error(`[mates] what ${r.cloud} had here could not be moved: ${e.message}`);
        r.leaving = true; // until the side just made is gone again
        try { await mac.remove(r.mac); } finally { r.mac = null; delete r.leaving; save(); changed(); }
        throw new Error("The mate's files could not be moved, so nothing was sent. Try again.");
      }
      if (approval) mac.update(r.mac, { approval });
      return save();
    }
    const why = cloud.whyNot();
    if (why) throw new Error(why);
    await ask(r, row, { ...(approval ? { approval } : {}), ...pickOf(choice, ["model", "effort"]) });
  }
  /** `stood`: how things stood when its owner pressed Send. What the box said then holds. */
  async function sendTo(r, text, { replyTo } = {}, stood = standing(r)) {
    if (!String(text || "").trim()) return;
    if (stood === "held") throw new Error("Mates was in the middle of this.");
    const stands = stood === "mac";
    if (!stands && homeIn(r, activeOf(r)) === "cloud" && !r.cloud) { await making.get(r.id)?.catch(() => {}); settle(r); } // it may be on its way already
    const rows = rowsOf(r), real = stands ? "mac" : rows[r.active] ? r.active : other(r.active), pick = stands ? null : r.pick ?? pickIn(r, real), home = pick?.home ?? real;
    if (home === "cloud" && home !== real) { const why = away(r); if (why) throw new Error(why); }
    const reply = replyFor(r, home, replyTo);
    const label = labelOf(home, pick?.agent ?? rows.mac?.agent), note = r.on && r.on !== label ? `Now on ${home === "cloud" && cloud.naming ? cloud.naming(label) : label}` : null;
    if (!r[home]) await make(r, home, rows[real], pick);
    else if (r.pick && !stands) await choose(r, home, r.pick, true); // the side it was picked for is there by now
    try {
      if (home === "mac") mac.send(r.mac, text, { ...reply, ...(note ? { note } : {}) });
      else {
        // A server that keeps copies has what was said here before the message leaves (`beforeSend`); another is told of it in the message.
        const packs = r.mac && !keeps(r.cloud);
        let told;
        const background = (empty, signal) => { told = macPart(r).findLast((i) => !i.queued)?.id; return tell(r.id, forCloud(r, empty), signal); };
        const had = new Set(note ? cloudPart(r).items.map((i) => i.id) : []);
        await cloud.send(r.cloud, text, { ...reply, ...(packs ? { background } : {}) });
        delete r.silent;
        const to = packs ? told : r.copied?.to;
        if (to) r.told.cloud = to;
        // Only now that it is sent, and at the message's own moment: this Mac's items go above the cloud's of the same time.
        if (r.mac && note) mac.tell(r.mac, note, cloudPart(r).items.find((i) => i.kind === "user" && !had.has(i.id))?.at);
      }
    } finally {
      save(); // a side made for a message that did not go stays, for the next try
      changed();
    }
    Object.assign(r, stands ? { on: label } : { active: home, pick: null, on: label });
    tidy(r);
    changed();
  }

  // ---- choosing and editing ----

  /** Why a mate cannot be moved to Casuro now, or null. */
  function away(r) {
    const { account } = inCloud();
    if (!account) return "Sign in to Mates Cloud first.";
    if (!r.cloud || rowsOf(r).cloud) return null;
    if (r.by && !samePerson(r.by, cloud.whose?.())) return "This mate is on Mates Cloud in another account. Sign in to that one first.";
    return r.org !== account.workspaceId ? "This mate is on Mates Cloud in another organization. Open that one first." : cloud.whyNot() || "Mates Cloud is still loading. Try again in a moment.";
  }

  /** The pick of a side that is still to be made, with only what that side has. */
  function picked(r, home, patch) {
    const had = r.pick?.home === home ? r.pick : {}, approval = patch.approval ?? had.approval, mode = approval ? { approval } : {};
    if (home === "mac") {
      const agent = patch.agent ?? had.agent;
      if (!NAMES[agent]) throw new Error("Choose Claude or Codex.");
      const how = { ...(agent === had.agent ? pickOf(had, HOW) : {}), ...Object.fromEntries(HOW.filter((k) => k in patch).map((k) => [k, patch[k] || undefined])) };
      return { home, agent, ...pickOf(mac.fit(agent, how), HOW), ...mode };
    }
    const { models } = inCloud(), model = patch.model || had.model || models[0]?.id, effort = "effort" in patch ? patch.effort : had.effort;
    return { home, ...mode, ...(model ? { model } : {}), ...(models.find((m) => m.id === model)?.efforts?.some((e) => e.id === effort) ? { effort } : {}) };
  }

  /** On a side that is there. One gone over to is set anew: what is not named is as that side has it by itself. */
  async function choose(r, home, patch, over) {
    if (home === "mac") {
      const next = { ...pickOf(patch, ["agent"]), ...Object.fromEntries(HOW.filter((k) => over || k in patch).map((k) => [k, patch[k]])) };
      if (Object.keys(next).length) mac.update(r.mac, next);
      return;
    }
    const next = pickOf(over ? { model: patch.model || inCloud().models[0]?.id, effort: patch.effort } : patch, ["model", "effort"]);
    if (Object.keys(next).length) await cloud.update(r.cloud, next);
    if (over && r.mac) void (async () => mac.browser?.show(r.mac, null))().catch(() => {}); // the window shows the other computer now
  }

  async function update(r, { home: wanted, host = hostOf(r), ...patch } = {}) {
    if (!HOSTS.includes(host)) throw new Error("Choose where it runs first.");
    const rows = rowsOf(r), stands = standing(r, rows) === "mac", real = activeOf(r, rows), now = homeIn(r, real, rows);
    if (wanted !== undefined && !Object.hasOwn(homes, wanted)) throw new Error("Choose what it runs on first.");
    if (wanted && !allows(host, wanted)) throw new Error(ONLY[host]);
    const home = wanted ?? (allows(host, now) ? now : host), over = home !== now || (stands && host === "mac");
    const common = pickOf(patch, COMMON), choice = Object.fromEntries(CHOICE.filter((k) => k in patch).map((k) => [k, patch[k]]));
    const chosen = Boolean(wanted || over || Object.keys(choice).length);
    if (home === "mac" && !r.mac && chosen) picked(r, home, choice); // or it is refused before anything is changed
    if (chosen && home === "cloud" && home !== real) { const why = away(r); if (why) throw new Error(why); }
    if (Object.keys(common).length) {
      // Out of reach, it is changed here, and there once it is back (`agree`).
      const waits = rows.mac && rows.cloud && inCloud().link !== "ready", there = rows.cloud && !waits ? ours(rows.cloud, common) : {};
      // What the side that answers may do is not said to be changed before it is.
      if (waits && common.approval && home === "cloud" && rows.cloud.approval !== undefined) throw new Error(cloud.whyNot() || "Mates Cloud is still loading. Try again in a moment.");
      if (waits) r.same ??= { mac: pickOf(rows.mac, COMMON), cloud: pickOf(rows.cloud, COMMON) };
      if (Object.keys(there).length) await cloud.update(r.cloud, there); // the one that can fail goes first
      if (rows.mac) mac.update(r.mac, common);
      if (r.pick && common.approval) r.pick.approval = common.approval; // the side to come may be the only one that has it
    }
    if (chosen) {
      if (stands && !wanted && !over) await choose(r, home, choice); // what stands in is changed, and the pick is not
      else if (!r[home]) r.pick = picked(r, home, { ...choice, ...pickOf(common, ["approval"]) });
      else { await choose(r, home, choice, home !== real); Object.assign(r, { pick: null, active: home }); delete r.stood; }
    }
    if (host !== hostOf(r)) {
      if (host === "dynamic") { delete r.host; if (r.mac && !r.cloud) r.due = dueNow(); } else { r.host = host; delete r.due; }
    }
    tidy(r);
    changed();
  }

  /** A new mate. A dynamic one made here is there at once, and its side in the cloud follows whenever it can. */
  async function create({ host = "dynamic", ...mate } = {}) {
    if (!Object.hasOwn(homes, mate.home)) throw new Error("Choose what it runs on first.");
    if (!HOSTS.includes(host)) throw new Error("Choose where it runs first.");
    if (!allows(host, mate.home)) throw new Error(ONLY[host]);
    if (mate.home === "cloud" && host === "dynamic") return await cloud.create(mate); // nothing is to be known of it here
    if (mate.home === "cloud") return await createThere(mate, host);
    const due = dueNow(), id = await mac.create(mate);
    list.push(entry(id, "mac", host === "dynamic" ? { due } : { host }));
    save();
    changed();
    return id;
  }
  /** One of the cloud alone. Its host is kept before the cloud is asked, or an app closed meanwhile would have it back as a dynamic one. */
  async function createThere(mate, host) {
    const r = { ...entry(`coming-${crypto.randomUUID()}`, "cloud", { host, coming: true }), cloud: null };
    list.push(r);
    try { await ask(r, mate, pickOf(mate, ["model", "effort"])); } catch (e) { if (r.org) settle(r); else drop(r); throw e; }
    changed();
    return r.cloud;
  }

  /**
   * Both sides. One in the cloud that cannot be reached, or is still being made, is removed at the next chance (`catchUp`); one that the server
   * refuses to remove leaves the mate as it was. It is kept before anything is taken away, so closing the app in the middle ends the same.
   */
  async function remove(r) {
    const had = r.cloud;
    r.leaving = r.ended = true;
    save();
    try {
      if (inCloud().link === "ready" && rowsOf(r).cloud) {
        try { await cloud.remove(r.cloud); r.cloud = null; } catch (e) { if (inCloud().link === "ready") throw e; }
      }
      if (r.cloud) cloud.letGo?.(r.cloud);
      if (r.mac) await mac.remove(r.mac);
      left(r);
    } catch (e) {
      delete r.ended;
      if (had && !r.cloud) { Object.assign(r, { active: "mac", org: null, by: null, told: {}, same: null, clientId: another(r.id) }); delete r.copied; delete r.noted; } // this Mac's side would not go
      tidy(r);
      throw e;
    } finally {
      delete r.leaving;
      changed();
    }
  }

  // ---- routines: each runs where it was made ----

  const planned = new Map(); // id -> { mac, cloud } as last read
  const allOf = (r) => HOMES.flatMap((home) => ((r[home] && planned.get(r.id)?.[home]) || []).map((x) => ({ ...x, home })));
  async function routines(r) {
    const there = rowsOf(r).cloud, read = { mac: r.mac ? mac.routines(r.mac) : [], cloud: (there && planned.get(r.id)?.cloud) || [] };
    planned.set(r.id, read);
    if (there) await within((async () => { const got = await cloud.routines(r.cloud); planned.set(r.id, { ...planned.get(r.id), cloud: got }); })(), CATCH_UP, () => {}); // later ones come as news
    return allOf(r);
  }
  async function homeOfRoutine(r, id) {
    const find = () => allOf(r).find((x) => x.id === id)?.home, home = find() ?? (await routines(r), find());
    if (!home) throw new Error("There is no such routine.");
    return home;
  }

  // ---- what the window asks ----

  async function call(r, channel, args) {
    const rows = rowsOf(r), real = activeOf(r, rows);
    if (!visible(r, rows)) throw nobody();
    /** The call as one side answers it. */
    const on = async (home) => { if (!rows[home]) throw new Error("This is not available here."); return await through(homes[home], channel)(r[home], ...args); };
    switch (channel) {
      case "chat": return await chat(r);
      case "older": return await older(r);
      case "routines": return await routines(r);
      case "saveRoutine":
        if (!args[0]?.id && !allows(hostOf(r), real)) throw new Error(ONLY[r.host]);
        return await on(args[0]?.id ? await homeOfRoutine(r, args[0].id) : real);
      case "removeRoutine": case "runRoutine": return await on(await homeOfRoutine(r, args[0]));
      case "seen": case "stop": { // whichever works
        const working = HOMES.filter((h) => (channel === "seen" ? rows[h] : busy(rows[h]))), ends = await Promise.allSettled((working.length ? working : [real]).map(on)), bad = ends.find((e) => e.status === "rejected");
        if (bad) throw bad.reason;
        return;
      }
      case "clearChat":
        await copying.get(r.id)?.catch(() => {});
        if (r.copied) throw new Error("A chat cannot be cleared on Mates Cloud.");
        if (!r.mac || !r.cloud) { await on(real); r.on = null; return save(); }
        if (r.silent && inCloud().link === "ready" && rows.cloud) await within((async () => cloud.chat(r.cloud))(), CATCH_UP, () => {});
        if (heardThere(r)) throw new Error("A chat cannot be cleared on Mates Cloud.");
        await on("mac");
        r.on = null;
        return save();
      default: return await on(/^(phone|screen)\./.test(channel) ? "cloud" : ON_MAC.includes(channel) && rows.mac ? "mac" : real);
    }
  }
  const IN_LINE = { send: sendTo, update, remove };

  /** A mate that goes to a side it does not have yet. */
  async function begin(id, born, patch) {
    const agent = born === "mac" ? mac.state().mates.find((m) => m.id === id)?.agent : undefined;
    const r = entry(id, born, { on: labelOf(born, agent), ...(born === "mac" ? { clientId: another(id) } : {}) }); // it may have had one before that was removed
    list.push(r);
    try { await update(r, patch); } catch (e) { tidy(r); throw e; }
  }

  return {
    check, mates, idOf, mapped, elsewhere, untold, create,
    /** Awaited before any message leaves for Casuro: all that was said here is there first. */
    async beforeSend(id) { const r = bySide("cloud", id); if (r) await copy(r); },
    /** This Mac may answer though Casuro was in the middle of something, until that is back. */
    standIn(id) { const r = byId(id); if (!r || !visible(r)) throw nobody(); if (standing(r) !== "held") return; r.stood = true; save(); changed(); },
    /** Whether there are words in a mate's box: who answers does not go back to Casuro over them. Without an id: the window is gone, and its boxes. */
    drafting(id, has) { if (id === undefined) drafts.clear(); else if (has) drafts.add(id); else drafts.delete(id); if (outs.size) changed(); },
    /** Which side answers its next message, or undefined where nothing is known of it here. */
    homeOf(id) { const r = byId(id); return r && homeIn(r, activeOf(r)); },
    /** The side on this Mac of a mate of the cloud, or null, and where its owner lets that one run. */
    sideOf: (cloudId) => bySide("cloud", cloudId)?.mac ?? null,
    hostOf(cloudId) { const r = bySide("cloud", cloudId); return r ? hostOf(r) : "dynamic"; },
    /** Its side in the cloud, or null. */
    cloudOf(id) { const r = bySide("mac", id); return (r && !r.ended && r.cloud) || null; },
    /** `hostOf`, of a mate of this Mac. */
    hostHere(id) { const r = bySide("mac", id); return r ? hostOf(r) : "dynamic"; },
    /** Whether its owner's pick for a mate of this Mac is this Mac. One this Mac only stands in for is not. */
    onMac(id) { const r = bySide("mac", id); return !r || (r.pick?.home ?? r.active) !== "cloud"; },
    /** The one id of a mate of this Mac, whether the window sees it now or not. */
    keyOf: (id) => bySide("mac", id)?.id ?? id,
    /** Those with a side in the cloud. */
    inBoth: () => list.filter((r) => r.cloud && !r.ended).map((r) => r.id),
    /** The window's call about a mate that is one of these or becomes one, as a promise. Undefined: it goes the way it always did. */
    handle(channel, id, args) {
      if (typeof id !== "string") return undefined;
      const known = byId(id);
      if (!known) {
        // A side the window knows by another id is not there under its own.
        if (bySide("mac", id) || bySide("cloud", id)) return Promise.reject(nobody());
        if (channel === "remove" && !mac.has(id) && inCloud().link !== "ready" && inCloud().mates.some((m) => m.id === id)) return inLine(id, async () => { if (byId(id)) throw nobody(); const r = entry(id, "cloud"); list.push(r); await remove(r); });
        if (others(alone(id)).length && !mac.has(id)) {
          if (channel === "chat") return chat(alone(id));
          if (channel === "older") return older(alone(id));
          if (channel === "send") return (async () => cloud.send(id, args[0], replyFor(alone(id), "cloud", args[1]?.replyTo)))();
        }
        const { host } = args[0] ?? {}, home = channel === "update" && (args[0]?.home || (host !== undefined && host !== "dynamic")), born = home && (mac.has(id) ? "mac" : inCloud().mates.some((m) => m.id === id) ? "cloud" : null);
        if (!born || (home === born && (host === undefined || host === "dynamic"))) return undefined;
        return inLine(id, async () => await (byId(id) ? update(byId(id), args[0]) : begin(id, born, args[0])));
      }
      if (!IN_LINE[channel]) return call(known, channel, args);
      const stood = channel === "send" && standing(known);
      if (stood) goingOut.set(id, (goingOut.get(id) ?? 0) + 1);
      const over = () => { if (stood) { const n = goingOut.get(id) - 1; if (n) goingOut.set(id, n); else goingOut.delete(id); changed(); } };
      return inLine(id, async () => {
        const r = byId(id);
        if (!r) return await through(mac.has(id) ? mac : cloud, channel)(id, ...args); // back to one side meanwhile
        if (!visible(r)) throw nobody();
        return channel === "send" ? await sendTo(r, args[0], args[1], stood) : await IN_LINE[channel](r, ...args);
      }).finally(over);
    },
    /** What a home says of one of its mates, as the window is to hear it. False: it is not one of these. */
    tell(home, channel, id, ...args) {
      const r = bySide(home, id) ?? (home === "cloud" && (channel === "on:cleared" || (channel === "on:item" && args[0].on)) && !unbornId(id) && others(alone(id)).length ? alone(id) : undefined);
      if (home === "mac" && r && ["on:item", "on:cleared", "on:notes"].includes(channel)) level.delete(r.id);
      if (!r) return home === "cloud" && unbornId(id);
      if (home === "cloud" && channel === "on:item" && r.silent && isWords(args[0])) { delete r.silent; save(); changed(); }
      if (!visible(r)) return true;
      if (channel === "on:routines") { planned.set(r.id, { ...planned.get(r.id), [home]: args[0] }); send(channel, r.id, allOf(r)); return true; }
      const [item] = args;
      if (channel === "on:item" && item.on) { const { items, from } = shownPart(r); if (items.length && from !== null && item.at < from) return true; } // it comes with the page of its time (`reveal`)
      if (channel === "on:item" && item.reply && !item.reply.id) args = [{ ...item, reply: { ...item.reply, id: answered(whole(r).filter((i) => i.id !== item.id && i.at <= item.at), item.reply) } }];
      send(channel, r.id, ...args);
      if (channel === "on:cleared" && home === "cloud") for (const i of give(r)) send("on:item", r.id, i); // the cloud tells only its own again
      return true;
    },
  };
}

module.exports = { createPairs };
