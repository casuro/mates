// What a phone may ask for: `Calls` of protocol.ts and nothing else, answered by the same functions as the window's (backends.cjs), each word of it
// checked first. Only a mate with a side on this Mac is there. No Electron here.
//
//   state     () => the window's `State`, now
//   handlers  backends.cjs's, by channel
//   filesOf   (mate id) => its folder on this Mac, or null
//   told      (error) => its sentence as the window would have it, with the server's own name in it

const { isHere, itemOf, pageOf, takesPhotos } = require("./trim.cjs");
const { KEY, drop, load, readPhoto, save } = require("./photos.cjs");
const { changeFor, modelsFor } = require("./runs.cjs");
const { isToken } = require("./push.cjs");

const MOST_TEXT = 50_000, MOST_ANSWER = 20_000;
/** An error for the person. Anything else that goes wrong is one general sentence, since it may hold what is nobody else's business. */
class Said extends Error {}
const GENERAL = "Something went wrong on your Mac. Try again.";
const NO_MATE = "This mate is not on your Mac any more.", UNKNOWN = "Your Mac does not understand this. Update Mates on both.";

/** The sentence of an error that was written for the person: the app's own are plain ones, whole sentences that name no file. */
function sentenceOf(e, told = (x) => x?.message) {
  if (e instanceof Said) return e.message;
  if (!(e instanceof Error) || e.name !== "Error" || e.syscall || e.errno || /^E[A-Z]{3,}$/.test(String(e.code ?? ""))) return GENERAL;
  const words = String(told(e) ?? "").trim();
  return words.length <= 300 && /^\p{Lu}[^\n]*[.?!]$/u.test(words) && !/(^|[\s"'(])(~|\.{0,2})\/\S|[\\{}<>]|:\/\//.test(words) ? words : GENERAL;
}

function createCalls({ filesOf, parts, state, handlers, stateFor, inView, notify, leave, flush, news, told, page }) {
  const mateHere = (id) => { if (typeof id !== "string" || id.length > 128 || !isHere(state().mates.find((m) => m.id === id))) throw new Said(NO_MATE); return id; };
  const text = (v, most) => { if (typeof v !== "string") throw new Said(UNKNOWN); if (v.length > most) throw new Said("This is too long. Shorten it first."); return v; };
  /** A chat as the window opens it, without what is the mate's alone. One too long for an answer begins later, and `older` brings the rest. */
  const chat = async (id) => (await handlers.chat(id)).map(itemOf).filter(Boolean);

  const mateOf = (id) => state().mates.find((m) => m.id === mateHere(id));
  /** The folder its photos go to. It may have moved to the cloud since the phone was told. */
  const roomOf = (id) => { const mate = mateOf(id), root = filesOf && takesPhotos(mate) ? filesOf(id) : null; if (!root) throw new Said("This mate cannot get photos now. It has to run on your Mac for that."); return root; };
  async function sendPhotos(conn, id, words, keys) {
    if (!Array.isArray(keys) || keys.length > parts.MAX_PHOTOS || new Set(keys).size !== keys.length || !keys.every((k) => typeof k === "string" && KEY.test(k))) throw new Said(UNKNOWN);
    const root = roomOf(id);
    text(words, MOST_TEXT - 500); // room for where they are
    const photos = conn.photos.take(keys);
    if (!photos) throw new Said("The photos did not arrive. Send them again.");
    const names = save(root, photos);
    if (!names) throw new Said("This mate's folder is full. Take something out of it on your Mac.");
    try { await handlers.send(id, parts.withPhotos(words.trim(), names)); } catch (e) { drop(root, names); throw e; }
  }

  const calls = {
    state: (conn) => stateFor(conn),
    async chat(conn, id) {
      mateHere(id);
      flush(); // what was heard until now is in what is read now
      const { items, more } = pageOf(await chat(id), page);
      if (more) conn.begins.set(id, items[0].id); else conn.begins.delete(id);
      return items;
    },
    async older(conn, id) {
      mateHere(id);
      const first = conn.begins.get(id);
      if (first !== undefined) {
        const all = await chat(id), at = all.findIndex((i) => i.id === first), { items, more } = pageOf(all.slice(0, Math.max(at, 0)), page);
        if (more) conn.begins.set(id, items[0].id); else conn.begins.delete(id);
        for (const item of items) news(conn, { kind: "item", mateId: id, item });
        if (items.length) return true;
      }
      const more = await handlers.older(id);
      flush(); // what it brought comes before the answer
      return Boolean(more);
    },
    async send(conn, id, words, photos = []) {
      mateHere(id);
      if (!Array.isArray(photos) || photos.length) return sendPhotos(conn, id, text(words, MOST_TEXT), photos);
      if (text(words, MOST_TEXT).trim()) await handlers.send(id, words);
    },
    /** One photo of a message to come, by a word of the phone's own. */
    photo(conn, key, data) {
      if (typeof key !== "string" || !KEY.test(key)) throw new Said(UNKNOWN);
      const bytes = filesOf && readPhoto(data, parts.MAX_PHOTO_BYTES);
      if (!bytes) throw new Said("This photo cannot be sent. Try another.");
      conn.photos.put(key, bytes);
    },
    /** One a phone sent before, by the name it has in the message. */
    photoOf(_conn, id, name) {
      const root = filesOf?.(mateHere(id)), bytes = root && load(root, name, parts.MAX_PHOTO_BYTES);
      if (!bytes) throw new Said("This photo is not on your Mac any more.");
      return bytes.toString("base64");
    },
    models: (_conn, id) => modelsFor(mateOf(id), state()),
    async setModel(_conn, id, pick) {
      const mate = mateOf(id);
      if (!pick || typeof pick !== "object" || typeof pick.id !== "string" || (pick.effort !== undefined && typeof pick.effort !== "string")) throw new Said(UNKNOWN);
      const change = changeFor(mate, state(), pick);
      if (!change) throw new Said("This model cannot be chosen now. Pick another.");
      if (Object.keys(change).length) await handlers.update(id, change);
    },
    async stop(_conn, id) { await handlers.stop(mateHere(id)); },
    async seen(_conn, id) { await handlers.seen(mateHere(id)); },
    async answer(_conn, needId, reply) {
      const said = reply?.answer;
      if (typeof needId !== "string" || needId.length > 128 || !["yes", "always", "no"].includes(said)) throw new Said(UNKNOWN);
      const words = reply.text === undefined ? undefined : text(reply.text, MOST_ANSWER), now = state(), need = now.needs.find((n) => n.id === needId);
      if (!need || !isHere(now.mates.find((m) => m.id === need.mateId))) return; // answered already
      if (need.kind === "takeover") throw new Said("This can only be done at your Mac.");
      if (said === "always" && !need.always) throw new Said("This can only be allowed once.");
      await handlers.answer(needId, { answer: said, ...(words?.trim() ? { text: words } : {}) });
    },
    inView(conn, id) { inView(conn, id === null ? null : mateHere(id)); },
    notify(conn, token, words) { if ((token !== null && !isToken(token)) || typeof words !== "boolean") throw new Said(UNKNOWN); notify(conn, token, words); },
    leave: (conn) => leave(conn),
  };
  const known = new Map(parts.CALLS.map((name) => [name, calls[name]]));
  const SAYS = new Set(["state", "chat", "older", "photoOf", "models"]); // those that answer with something

  /** Writes the answer, or its error. */
  return async function answer(conn, { id, call, args }) {
    let value = null;
    try {
      const fn = known.get(call);
      if (!fn || !Array.isArray(args) || args.length > 3) throw new Said(UNKNOWN);
      const got = await fn(conn, ...args);
      if (SAYS.has(call)) value = got;
      conn.write({ t: "answer", id, value });
    } catch (e) {
      const error = sentenceOf(e, told);
      if (error === GENERAL) console.error(`[phone] ${known.has(call) ? call : "a call"} failed: ${e?.code ?? e?.name ?? "no name"}`);
      conn.write({ t: "answer", id, error });
    }
  };
}

module.exports = { createCalls, sentenceOf, GENERAL };
