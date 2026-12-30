// What the person said to a mate on the server and is not known to have arrived. A message is on the disk here, with whose it is, before anything
// is done with it, and leaves only when the server is known to have it, or has refused it at the first try. No sign-out, no other person's sign-in and
// no restart empties it. One file for every mate of everyone who was signed in on this computer; conversation.cjs sends what is in it.
//
//   an entry  { id, mate, org, by: { server, person }, text, at, queued?, open?, unprompted? }
//   queued    it waits until the mate has finished
//   open      it may have left: from then on only the same words go out under its id, and "no answer" is not "not sent"

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const keyOf = (id) => `desktop:${id}`;
/** The submission the server makes of a message with that key (Flue's deriveKeyedSubmissionId, a fixed format; "Mate" is the agent's name there). */
const submissionOf = (mate, id) => `sub_ik_${crypto.createHash("sha256").update(`flue-submission-key\nMate\n${mate}\n${keyOf(id)}`).digest("hex").slice(0, 32)}`;

/** On the disk before it takes the old one's place: a power cut leaves the old file or the new one, whole. */
function writeSafely(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`, fd = fs.openSync(tmp, "w", 0o600);
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

function createOutbox(file) {
  let all = read();
  function read() {
    let text; try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") console.error(`[mates] what waits to be sent could not be read: ${e.message}`); return []; }
    try { const list = JSON.parse(text); if (Array.isArray(list)) return list; } catch {}
    try { fs.renameSync(file, `${file}.unreadable`); } catch {}
    console.error("[mates] what waits to be sent could not be read; it was put aside");
    return [];
  }
  /** Only what is on the disk counts: when it cannot be written, nothing has changed. */
  function set(next) { writeSafely(file, JSON.stringify(next)); all = next; }
  const isBy = (e, by) => Boolean(by) && e.by.server === by.server && e.by.person === by.person;
  return {
    /** The mates one person has something open to. */
    mates: (by) => [...new Set(all.filter((e) => isBy(e, by)).map((e) => e.mate))],
    /** Nothing more is sent to a mate that was removed. */
    forget(mate) { if (all.some((e) => e.mate === mate)) set(all.filter((e) => e.mate !== mate)); },
    /** One person's messages to one mate, in the order they were said. */
    line(mate, org, by) {
      const mine = (e) => e.mate === mate && isBy(e, by);
      return {
        list: () => all.filter(mine),
        /** A new one, or a known one changed. */
        put(entry) {
          const next = { ...entry, mate, org, by }, at = all.findIndex((e) => mine(e) && e.id === entry.id);
          set(at < 0 ? [...all, next] : all.with(at, next));
        },
        drop(id) { if (all.some((e) => mine(e) && e.id === id)) set(all.filter((e) => !(mine(e) && e.id === id))); },
        submission: (id) => submissionOf(mate, id),
      };
    },
  };
}

/** The same for a conversation whose messages are not kept: an app builder's. */
function inMemory() {
  let all = [];
  return { list: () => all, put(e) { const at = all.findIndex((x) => x.id === e.id); all = at < 0 ? [...all, e] : all.with(at, e); }, drop(id) { all = all.filter((e) => e.id !== id); }, submission: () => null };
}

module.exports = { createOutbox, inMemory, keyOf, writeSafely };
