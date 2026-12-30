// The saved history of an app on the server (apps/web/convex/microApps/localWork.ts), for its copy on this Mac: ../local-apps/sync.cjs asks this and nothing
// else of Casuro. A no comes back as { refused }, as the server says it. What says nothing about the app, as a line that drops, is an error with the code "offline".

const fs = require("node:fs");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const PATIENCE = 20_000, SAVING = 180_000, CARRY = 300_000; // what is asked waits for a line that dropped, and would do so for ever
const offline = (text = "Mates Cloud cannot be reached. Check your connection.") => Object.assign(new Error(text), { code: "offline" });

/**
 *   api, ask, fetch   as in index.cjs
 *   ready    () => whether it is reached, with somebody signed in
 *   who      () => { org, admin, by: { server, person } } or null
 *   device   { id, name() }: this Mac, for the one turn at a time
 */
function createAppWork({ api, ask, fetch, ready, who, device }) {
  const work = () => api().microApps.localWork;
  async function call(kind, name, args, otherwise, ms = PATIENCE) {
    if (!ready()) throw offline();
    let timer;
    try { return await Promise.race([ask(kind, work()[name], args, otherwise), new Promise((_, no) => { timer = setTimeout(() => no(offline()), ms); })]); } catch (e) {
      throw ready() ? e : offline(); // it went away meanwhile
    } finally { clearTimeout(timer); }
  }
  async function carry(url, init) {
    let res;
    try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(CARRY) }); } catch { throw offline("The app could not be carried between this Mac and Mates. Check your connection."); }
    if (!res.ok) throw offline(`The app could not be carried between this Mac and Mates (${res.status}).`); // an address only lives a while: asked anew the next time
    return res;
  }
  const mine = () => ({ device: device.id });
  return {
    ready, who,
    create: ({ org, ...app }) => call("mutation", "create", { organizationId: org, ...app }, "The app could not be added to Mates. Try again."),
    head: (appId) => call("action", "head", { appId }, "The app's newest version could not be read. Try again."),
    claim: (appId) => call("mutation", "claim", { appId, ...mine(), deviceName: device.name() }, "The app could not be read. Try again."),
    renew: (appId) => call("mutation", "renew", { appId, ...mine() }, ""),
    release: (appId) => call("mutation", "release", { appId, ...mine() }, ""),
    setHost: (appId, host) => call("mutation", "setHost", { appId, host }, "That could not be saved. Try again."),
    /** `picture`: a JPEG of its first page, as version `commit` shows it. */
    async cover(appId, commit, picture) {
      const url = await call("mutation", "coverUpload", { appId }, "");
      if (!url) return;
      const { storageId } = await (await carry(url, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: picture })).json();
      await call("mutation", "setCover", { appId, commit, storageId }, "");
    },
    async download(url, file) { await pipeline(Readable.fromWeb((await carry(url)).body), fs.createWriteStream(file, { mode: 0o600 })).catch(() => { throw offline(); }); },
    /** The upload and then the save. { head } or { refused, ... }. */
    async save({ file, message, by, ...at }) {
      const to = await call("action", "saveUrls", { ...at, ...mine() }, "The app could not be saved in Mates. Try again.");
      if (to.refused) return to;
      if (to.putUrl) await carry(to.putUrl, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: await fs.promises.readFile(file) });
      return await call("action", "save", { ...at, ...mine(), message, ...(by ? { by } : {}) }, "The app could not be saved in Mates. Try again.", SAVING);
    },
  };
}

module.exports = { createAppWork };
