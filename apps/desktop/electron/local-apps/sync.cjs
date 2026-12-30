// An app's work between its folder on this Mac and Casuro's saved history (docs/mates-desktop.md, "One app, two places"). Nothing is ever written
// over: a save names the version it follows and is refused when there is a newer one, which is then taken in, merged and checked first.
//
// Whether something is still to be sent is never a flag that could be wrong: it is whether the folder's last commit is the one Casuro is known to
// have (`base`). So an upload cut by quitting, or an answer that was lost, is only done again, and the server knows a commit it has.
//
// Of an app's record (index.cjs keeps them, apps.json), this file reads and writes:
//
//   id        its folder's name, and what the window knows it by
//   cloud     its id on the server, or null: it has no place there
//   org, by   whose that place is: the organization, and { server, person }
//   base      the last commit both have; null: none
//   placing   { org, by }: the server was asked for a place and has not answered. Asked again with the same `clientId`, it gives the same one
//   clientId  the id it is asked for with
//   unchecked a merge that git could do, and `check` has not passed
//   stuck     { head, why }: Casuro's version it could not be brought together with, or { commit, why }: one of here Casuro does not take. Neither is
//             tried again by itself
//
//   git, projects   git.cjs, project.cjs
//   server          cloud/app-work.cjs: who(), ready(), create, head, claim, renew, release, save, download
//   solve           (id, { conflicts, theirs, log }) => whether the builder brought them together; it has committed then
//   save            () the records are to be kept; `gone(r)`: its place on the server is not there any more

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const TRIES = 5; // others may save meanwhile
const RENEW = 60_000; // a claim ends by itself after 3 minutes
const samePerson = (a, b) => Boolean(a && b && a.server === b.server && a.person === b.person);
const coded = (code, text) => Object.assign(new Error(text), { code });
/** Nothing is wrong with the app: it goes another time. */
const later = (e) => e?.code === "offline" || e?.code === "busy";
const APART = "Changes here and newer ones in Mates do not fit together yet. Ask the builder to bring them together.";
const TOGETHER = "Bring in the newer version from the cloud";

function createSync({ dir, git, projects, server, solve, save = () => {}, gone = () => {}, renewEvery = RENEW }) {
  const folder = (r) => projects.folder(r.id);
  const claims = new Map(); // id -> the timer that renews it
  const placing = new Map(); // id -> the asking under way

  // One thing at a time in each folder: a merge and an upload must not cross.
  const lines = new Map();
  function inLine(r, act) {
    const turn = (lines.get(r.id) || Promise.resolve()).then(act), after = turn.catch(() => {});
    lines.set(r.id, after);
    void after.then(() => { if (lines.get(r.id) === after) lines.delete(r.id); });
    return turn;
  }

  /** Whether the server can be asked about this app now: it is reached, and whoever is signed in is whose place it is. */
  const reaches = (r) => Boolean(r.cloud && server.ready() && samePerson(r.by, server.who()?.by));
  /** Why its work cannot go to Casuro now, or null. */
  function whyNot(r) {
    const who = server.who();
    if (!who) return "Sign in to Mates Cloud first.";
    if (r.cloud && !samePerson(r.by, who.by)) return "This app is on Mates Cloud in another account. Sign in to that one first.";
    if (!server.ready()) return "Mates Cloud cannot be reached. Check your connection.";
    return r.cloud || who.admin ? null : "Only an admin can add an app to this organization.";
  }

  /** A place for a bundle, gone again afterwards. What a quit left behind goes at the next start (`tidy`). */
  async function withFile(r, act) {
    const file = path.join(dir, "bundles", `${r.id}-${crypto.randomBytes(4).toString("hex")}.bundle`);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    try { return await act(file); } finally { await fs.promises.rm(file, { force: true }).catch(() => {}); }
  }

  // ---- taking ----

  /** What was changed in the folder by hand, or by a turn that was cut, is a version of its own before anything is merged. */
  async function keepLoose(r) {
    const at = folder(r);
    if (!(await git.merging(at)) && (await git.changed(at)).length) await git.commit(at, { message: "Changes made in the folder" });
  }

  const apart = (r, theirs) => { r.stuck = { head: theirs, why: APART }; save(); return coded("apart", APART); };
  /** What two people wrote must work together too: the packages and the data may be others now. */
  async function checkIt(r, theirs) {
    await projects.ready(r.id);
    const { ok, log } = await projects.check(r.id);
    if (!ok && !(await solve(r.id, { conflicts: [], theirs, log }))) throw apart(r, theirs);
    delete r.unchecked;
    save();
  }
  /** A merge with conflicts is brought to its end, or given up: then what is here stays as it was before it. */
  async function endMerge(r, theirs) {
    const at = folder(r), conflicts = await git.conflicts(at);
    if (!conflicts.length) await git.commit(at, { message: TOGETHER });
    else if (!(await solve(r.id, { conflicts, theirs }))) {
      if (await git.merging(at)) await git.abort(at);
      delete r.unchecked;
      throw apart(r, theirs);
    }
  }

  /** Brings Casuro's newest version into the folder. Answers whether it changed. */
  async function takeNow(r) {
    const known = await server.head(r.cloud);
    if (!known) { gone(r); return false; }
    const { commit, bundleUrl } = known, at = folder(r);
    const settled = (is) => { if (r.base !== is || r.stuck) { r.base = is; delete r.stuck; save(); } };
    if (!projects.has(r.id)) {
      if (!commit) throw coded("empty", "This app has no saved version yet.");
      await withFile(r, async (file) => { await server.download(bundleUrl, file); await projects.fromBundle(r.id, file, commit); });
      settled(commit);
      return true;
    }
    if (await git.merging(at)) await endMerge(r, commit); // the app was closed in the middle of it
    if (r.unchecked) await checkIt(r, commit);
    if (!commit) return false;
    if ((await git.has(at, commit)) && (await git.contains(at, commit, await git.head(at)))) { settled(commit); return false; }
    await withFile(r, async (file) => { await server.download(bundleUrl, file); await git.fetch(at, file); });
    await keepLoose(r);
    if (await git.contains(at, await git.head(at), commit)) {
      await git.forward(at, commit);
      settled(commit);
      await projects.ready(r.id);
      return true;
    }
    r.unchecked = true; // before the merge: closing the app right after it must not pass it off as checked
    save();
    const { conflicts } = await git.merge(at, commit).catch(async (e) => { if (!(await git.merging(at))) { delete r.unchecked; save(); } throw e; }); // it never began
    if (conflicts) await endMerge(r, commit);
    await checkIt(r, commit);
    settled(commit);
    return true;
  }

  // ---- sending ----

  const isOpen = async (r) => Boolean(r.unchecked) || (await git.merging(folder(r)));
  /** Whether the folder has something Casuro does not. */
  const unsent = async (r) => projects.has(r.id) && ((await isOpen(r)) || (await git.head(folder(r))) !== (r.base ?? null));

  /** `quietly`: nobody waits for it, so what did not go before is not tried again as it was. */
  async function sendNow(r, { loose = false, quietly = false, by } = {}) {
    const at = folder(r);
    if (!projects.has(r.id)) return;
    if (loose) await keepLoose(r);
    for (let n = 0; n < TRIES; n++) {
      if (await isOpen(r)) { if (quietly && r.stuck) return; await takeNow(r); if (!r.cloud) return; }
      const commit = await git.head(at), parent = r.base ?? null;
      if (commit === parent || (quietly && r.stuck?.commit === commit)) return;
      const [last] = await git.log(at, { limit: 1 });
      const said = await withFile(r, async (file) => { await git.bundle(at, file); return await server.save({ appId: r.cloud, parent, commit, message: last?.message || "Saved on a Mac", by, file }); });
      if (!said.refused) { r.base = commit; delete r.stuck; save(); continue; } // something may have been committed meanwhile
      if (said.refused === "gone") return gone(r);
      if (said.refused === "busy") throw coded("busy", `${said.by || "Somebody else"} is building this app right now. Try again when it is done.`);
      if (said.refused === "check") { r.stuck = { commit, why: said.why }; save(); throw coded("refused", said.why); }
      if (said.refused !== "moved") continue; // the upload did not arrive
      if (quietly && r.stuck?.head === said.head) return;
      await takeNow(r);
      if (!r.cloud) return;
    }
    throw coded("busy", "This app could not be saved in Mates yet. Try again in a moment.");
  }

  // ---- its place on the server ----

  const another = (r) => `${r.id}-${crypto.randomUUID()}`;
  /** Asked for once, whoever asks and however often, also where the answer was lost. */
  function place(r) {
    if (r.cloud) return Promise.resolve();
    const known = placing.get(r.id);
    if (known) return known;
    const asked = (async () => {
      const why = whyNot(r);
      if (why) throw new Error(why);
      const { org, by } = server.who();
      // The one asked for before may be there, and is somebody else's: it is not this one's place.
      if (r.placing && !(samePerson(r.placing.by, by) && r.placing.org === org)) r.clientId = another(r);
      const ask = () => { r.clientId ??= r.id; r.placing = { org, by }; save(); return server.create({ org, name: r.name, clientId: r.clientId, host: r.host ?? "dynamic" }); };
      let made;
      try {
        made = await ask().catch((e) => { if (!/was removed/.test(e.message)) throw e; r.clientId = another(r); return ask(); });
      } catch (e) { if (!later(e)) delete r.placing; save(); throw e; }
      Object.assign(r, { cloud: made.appId, org, by, base: null });
      delete r.placing; delete r.due;
      save();
    })().finally(() => placing.delete(r.id));
    placing.set(r.id, asked);
    return asked;
  }

  // ---- one turn at a time ----

  function letGo(r) {
    if (!claims.has(r.id)) return;
    clearInterval(claims.get(r.id));
    claims.delete(r.id);
    if (reaches(r)) void server.release(r.cloud).catch(() => {}); // it ends by itself
  }
  async function claim(r) {
    const said = await server.claim(r.cloud);
    if (said?.refused === "gone") return gone(r);
    if (said?.refused) throw coded("busy", `${said.by || "Somebody else"} is building this app right now. Try again when it is done.`);
    clearInterval(claims.get(r.id));
    const timer = setInterval(() => { if (reaches(r)) void server.renew(r.cloud).catch(() => {}); }, renewEvery); // also takes it back after a time out of reach
    timer.unref?.();
    claims.set(r.id, timer);
  }

  return {
    whyNot, reaches, place, unsent,
    /** The newest version comes here. */
    take: (r) => inLine(r, () => takeNow(r)),
    /** All that is here goes there, also what was changed by hand. */
    send: (r, more) => inLine(r, () => sendNow(r, { loose: true, ...more })),
    sendQuietly: (r) => inLine(r, async () => { if (reaches(r) && (await unsent(r))) await sendNow(r, { quietly: true }); }),
    /** Before a turn: it is this Mac's, and begins from the newest version. Out of reach, it begins from what is here. */
    async before(r) {
      if (!reaches(r)) return;
      try { await claim(r); } catch (e) { if (e.code === "offline") return; throw e; }
      // What does not fit together now is no reason not to work: nothing of it is lost, and it is tried again after the turn.
      try { if (r.cloud) await inLine(r, () => takeNow(r)); } catch (e) { if (!["offline", "apart"].includes(e.code)) { letGo(r); throw e; } }
    },
    /** After a turn, however it ended. */
    async after(r, more) {
      try { if (reaches(r)) await inLine(r, () => sendNow(r, more)); } catch (e) { if (!later(e)) throw e; } finally { letGo(r); }
    },
    letGo,
    close() { for (const timer of claims.values()) clearInterval(timer); claims.clear(); },
    /** Files of uploads that were cut. */
    tidy() { fs.rmSync(path.join(dir, "bundles"), { recursive: true, force: true }); },
  };
}

module.exports = { createSync, samePerson, later };
