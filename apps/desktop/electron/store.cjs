// Everything the app keeps, as plain files a person can open: one folder per mate, holding
//
//   mate.json      who it is: name, job, face, the id of its own avatar, its voice on a call, which agent it runs on, its conversations there, what its owner allowed for good
//   notes.md       what it remembers, written by it and by its owner
//   old-notes/     the last 10 of those that something was taken out of
//   chat.json      the conversation
//   routines.json  what it does on a schedule
//   files/         the only folder its file tools reach
//
// A mate of Mates Cloud alone that worked on this Mac has a folder there too (`guests`), with files/ and guest.json.
//
// Nothing here is a secret, and nothing leaves the computer. No Electron in this file, so tests run it.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

/** Written beside the file and moved over it, so a crash leaves the old one or the new one, never half. */
function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`, fd = fs.openSync(tmp, "w", 0o600);
  // On the disk before it takes the old one's place: without this, a power cut can leave an empty file under the right name.
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
const list = Array.isArray, object = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
/** What the file holds, `fallback` when there is none, or null when it is there and cannot be used. */
function parse(file, fallback, right) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { return e.code === "ENOENT" ? fallback : null; }
  try { const v = JSON.parse(text); return right(v) ? v : null; } catch { return null; }
}
const aside = (file) => fs.renameSync(file, `${file}.unreadable-${Date.now()}`);

const OLD_NOTES = 10;
const ID = /^[a-z0-9]{12}$/, GUEST = /^(?![a-z0-9]{12}$)[\w-]{1,64}$/; // the server's ids are longer
/** The id of its own avatar (avatars.cjs), or null for none. */
const avatarId = (v) => (typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : null);
const newId = () => crypto.randomBytes(6).toString("hex");

function openStore(root) {
  const home = path.join(root, "mates");
  fs.mkdirSync(home, { recursive: true });
  const dir = (id) => { if (!ID.test(String(id))) throw new Error("There is no such mate."); return path.join(home, id); };
  const at = (id, name) => path.join(dir(id), name);

  // Files that are there but cannot be used. They are left exactly as they are: every read of one is an
  // error, so nothing is saved over it, and its mate is shown with what is wrong.
  const broken = new Map(); // file -> what to say
  function read(id, name, fallback, right, what) {
    const file = at(id, name), v = parse(file, fallback, right);
    if (v !== null) { broken.delete(file); return v; }
    broken.set(file, `${what} could not be opened. The file is still there: ${file}`);
    throw new Error(broken.get(file));
  }
  const problem = (id) => [...broken].find(([file]) => path.dirname(file) === dir(id))?.[1] || null;

  const none = () => new Error("There is no such mate.");
  const mate = (id) => {
    if (!fs.existsSync(dir(id))) throw none();
    const m = read(id, "mate.json", {}, object, "This mate");
    if (m.id !== id) { if (!fs.existsSync(at(id, "mate.json")) && !left(id)) throw none(); broken.set(at(id, "mate.json"), `This mate could not be opened. What it has is still there: ${dir(id)}`); throw new Error(problem(id)); }
    return m;
  };
  /** Moved to a folder beside the others, not erased. */
  function putAside(id, from) {
    const to = path.join(root, "removed", `${id}-${Date.now()}`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
  }

  // ---- mates of Mates Cloud alone ----

  const room = (id) => { if (!GUEST.test(String(id))) throw none(); return path.join(home, id); };
  const guestFile = (id) => path.join(room(id), "guest.json");
  const guests = {
    /** Each with the organization it is in. */
    list: () => fs.readdirSync(home).filter((id) => guests.has(id)).map((id) => ({ id, org: guests.read(id).org })),
    has: (id) => GUEST.test(String(id)) && fs.existsSync(guestFile(id)),
    /** { org, known }: what its owner allowed, as in a mate.json. One that cannot be read allows nothing. */
    read: (id) => ({ known: [], ...parse(guestFile(id), {}, object) }),
    save: (id, patch) => writeFile(guestFile(id), JSON.stringify({ ...guests.read(id), ...patch }, null, 2)),
    files: (id) => { const f = path.join(room(id), "files"); fs.mkdirSync(f, { recursive: true }); return f; },
    remove: (id) => putAside(id, room(id)),
    /** It has a side on this Mac now, which was just made: what it had goes there. The files move last and at once, so a failure leaves them where they were. */
    moveIn(id, mateId) {
      const to = at(mateId, "files");
      saveMate({ ...mate(mateId), known: guests.read(id).known });
      fs.rmdirSync(to); // still empty, or this is refused
      fs.renameSync(guests.files(id), to);
      try { fs.rmSync(room(id), { recursive: true }); } catch { /* nothing of worth is left in it */ }
    },
  };

  /** Whether a folder without a mate.json holds anything worth showing. */
  const left = (id) => ["chat.json", "notes.md", "routines.json"].some((n) => fs.existsSync(at(id, n)));
  const saveMate = (m) => { writeFile(at(m.id, "mate.json"), JSON.stringify(m, null, 2)); return m; };

  return {
    root,
    settings() {
      const file = path.join(root, "settings.json"), s = parse(file, {}, object);
      if (s === null) aside(file); // the app must open without it; it is kept beside the new one
      const { place, places, ...kept } = s || {}; // from when a server's web app could be opened in the window
      return kept;
    },
    saveSettings(patch) { const next = { ...this.settings(), ...patch }; writeFile(path.join(root, "settings.json"), JSON.stringify(next, null, 2)); return next; },

    /** The mates that also have a side in Mates Cloud (pairs.cjs). Without the file each side is a mate of its own, so one that cannot be read is put aside. */
    pairs() { const file = path.join(root, "pairs.json"), v = parse(file, [], list); if (v === null) aside(file); return (v || []).filter((r) => object(r) && typeof r.id === "string").map((r) => ({ ...r, told: r.told || {} })); },
    savePairs: (all) => writeFile(path.join(root, "pairs.json"), JSON.stringify(all, null, 2)),

    /** What was said earlier in long chats, summed up (summaries.cjs): { [mate id]: [...] }. They can be written anew, so a file that cannot be read is left behind. */
    summaries() { return parse(path.join(root, "summaries.json"), {}, (v) => object(v) && Object.values(v).every(list)) || {}; },
    saveSummaries: (all) => writeFile(path.join(root, "summaries.json"), JSON.stringify(all, null, 2)),

    /** Every mate there is a folder of. One that cannot be opened is there too, with `problem` and little else. */
    mates: () => fs.readdirSync(home).filter((id) => ID.test(id)).flatMap((id) => {
      try { return [mate(id)]; } catch (e) {
        if (!problem(id)) return []; // an empty folder
        return [{ id, name: "Could not be opened", job: "", face: "penguin", agent: "claude", template: null, createdAt: fs.statSync(dir(id)).birthtimeMs, sessions: {}, problem: e.message }];
      }
    }).sort((a, b) => a.createdAt - b.createdAt),
    has: (id) => ID.test(String(id)) && fs.existsSync(dir(id)),
    mate,
    problem,
    createMate({ name, job, face, avatar, voice, agent, template }) {
      const m = { id: newId(), name: String(name || "").trim().slice(0, 40) || "Mate", job: String(job || "").trim().slice(0, 4000), face: String(face || "penguin"), avatar: avatarId(avatar), ...(voice ? { voice: String(voice).slice(0, 40) } : {}), agent, template: template ? String(template).slice(0, 40) : null, createdAt: Date.now(), sessions: {} };
      fs.mkdirSync(at(m.id, "files"), { recursive: true });
      return saveMate(m);
    },
    updateMate: (id, patch) => saveMate({ ...mate(id), ...patch, id }),
    removeMate(id) {
      putAside(id, dir(id));
      for (const file of broken.keys()) if (path.dirname(file) === dir(id)) broken.delete(file);
    },

    notes: (id) => { try { return fs.readFileSync(at(id, "notes.md"), "utf8"); } catch (e) { if (e.code === "ENOENT") return ""; throw e; } },
    saveNotes: (id, text) => writeFile(at(id, "notes.md"), String(text)),
    /** Keeps the notes as they are now, beside them, and the nine before. */
    keepNotes(id) {
      const old = at(id, "old-notes"), name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${newId().slice(0, 4)}.md`;
      writeFile(path.join(old, name), this.notes(id));
      for (const f of fs.readdirSync(old).filter((n) => n.endsWith(".md")).sort().slice(0, -OLD_NOTES)) fs.rmSync(path.join(old, f));
    },

    chat: (id) => read(id, "chat.json", [], list, "This chat"),
    saveChat: (id, items) => writeFile(at(id, "chat.json"), JSON.stringify(items)),
    /** A chat that cannot be opened is put aside, so that a new one can begin. */
    setChatAside(id) { const file = at(id, "chat.json"); if (broken.delete(file)) aside(file); },

    routines: (id) => read(id, "routines.json", [], list, "The routines"),
    saveRoutines: (id, list) => writeFile(at(id, "routines.json"), JSON.stringify(list, null, 2)),

    files: (id) => { const f = at(id, "files"); fs.mkdirSync(f, { recursive: true }); return f; },
    guests,
  };
}

module.exports = { openStore, avatarId, newId, writeFile };
