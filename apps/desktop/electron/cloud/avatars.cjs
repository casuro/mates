// Own avatars on the server (apps/web/convex/mates/avatars.ts), for ../avatars.cjs, which keeps their pictures on this Mac. The server draws them,
// bills them and says no; this file only asks.

const NOT_NOW = "The avatar could not be made. Try again.", NOT_SENT = "The avatar could not be sent to Mates Cloud. Try again.";

/**
 *   api, ask, mutate, feed, unfeed, fetch   as in index.cjs
 *   home     () => the open organization, or null
 *   ready    () => whether it can be asked now, `reached` () => whether its lists are as they are there
 */
function createCloudAvatars({ api, ask, mutate, feed, unfeed, fetch, home, ready, reached }) {
  const fns = () => api().mates.avatars;
  async function upload(bytes, type = "image/png") {
    const to = await mutate(fns().uploadUrl, { organizationId: home() }, NOT_SENT);
    let id; try { const res = await fetch(to, { method: "POST", headers: { "content-type": type }, body: bytes, signal: AbortSignal.timeout(60_000) }); if (res.ok) ({ storageId: id } = await res.json()); } catch { /* said below */ }
    if (!id) throw new Error(NOT_SENT);
    return id;
  }
  const sent = async ({ words, references }) => ({ words, ...(references.length ? { references: await Promise.all(references.map((r) => upload(r.bytes, r.type))) } : {}) });
  return {
    org: home, ready, reached, upload,
    start: async (asked) => await mutate(fns().start, { organizationId: home(), ...await sent(asked) }, NOT_NOW),
    redraft: async (avatarId, asked) => { await mutate(fns().redraft, { avatarId, ...await sent(asked) }, NOT_NOW); },
    choose: async (avatarId, pick) => { await mutate(fns().choose, { avatarId, pick }, NOT_NOW); },
    again: async (avatarId, state) => { await mutate(fns().again, { avatarId, state }, NOT_NOW); },
    drop: async (avatarId) => { await mutate(fns().drop, { avatarId }, NOT_NOW); },
    adopt: async (made) => await mutate(fns().adopt, { organizationId: home(), ...made }, NOT_SENT),
    fill: async (made) => { await mutate(fns().fill, made, NOT_SENT); },
    /** Whether it is still there: the server deletes one its mate no longer wears. */
    has: async (avatarId) => Boolean(await ask("query", fns().get, { avatarId }, NOT_SENT)),
    /** Tells of it as it is made; answers with how to stop that. */
    follow(avatarId, tell) {
      const key = `avatar:${avatarId}`;
      void (async () => feed(key, [[fns().get, { avatarId }]], (value) => value, tell))().catch(() => {}); // what is not told now comes with the connection
      return () => unfeed(key);
    },
  };
}

module.exports = { createCloudAvatars };
