// Which chats the person has in front of them on this Mac, or on an iPhone that is connected to it (phone-link/), for Mates Cloud: their phone stays quiet for those, and only for those.
// The server lets a chat it heard nothing of for two and a half minutes go (apps/web/convex/mates/push.ts), so it is told again while it lasts.

const BEAT = 2 * 60_000;

/** `mark(id, here)`: tells the server; false when it cannot be told now. `idOf`: the server's id of a mate of the window, or null. */
function createPresence({ mark, idOf, beat = BEAT }) {
  const told = new Set(); // the server's ids it has as in view
  const away = new Set(); // why nobody can be there: "asleep", "locked"
  let chats = [], onPhone = [], front = false, timer = null;
  const sent = new Set(); // on their way
  const tell = (id, here) => {
    const done = mark(id, here);
    if (done) { const one = Promise.resolve(done).catch(() => {}).finally(() => sent.delete(one)); sent.add(one); }
    return Boolean(done);
  };
  function sync(again = false) {
    const now = new Set([...(front && !away.size ? chats : []), ...onPhone].map(idOf).filter(Boolean));
    for (const id of [...told]) if (!now.has(id)) { told.delete(id); tell(id, false); }
    for (const id of now) if (again || !told.has(id)) { if (tell(id, true)) told.add(id); else told.delete(id); }
    if (now.size && !timer) { timer = setInterval(() => sync(true), beat); timer.unref?.(); }
    if (!now.size && timer) { clearInterval(timer); timer = null; }
  }
  return {
    /** The window's own word for the chats it shows. */
    chats(ids) { chats = Array.isArray(ids) ? ids.map(String).slice(0, 20) : []; sync(); },
    front(is) { front = is; sync(); },
    /** Those on an iPhone, wherever the person is: a locked Mac says nothing of them. */
    onPhone(ids) { onPhone = ids; sync(); },
    /** Whether a mate's chat is in front of somebody at this Mac. */
    sees: (id) => front && !away.size && chats.includes(id),
    away(why, is) { if (is) away.add(why); else away.delete(why); sync(); },
    /** Something changed: a chat that could not be told of may be now. */
    look: () => sync(),
    /** Resolves when the server has heard that nobody is here, or after `most`. */
    async close(most = 1000) { chats = onPhone = []; sync(); await Promise.race([Promise.all([...sent]), new Promise((r) => { setTimeout(r, most).unref?.(); })]); },
  };
}

module.exports = { createPresence };
