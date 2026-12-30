// Fetches a file the app does not come with, and keeps it only when it is the one that was meant: the voice (speech-engine.cjs) and what works
// on the whole Mac (mac-engine.cjs).

const { createHash } = require("node:crypto");
const fs = require("node:fs");

const NO_CONNECTION = /INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|NETWORK_CHANGED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH/;
/** `what` could not be fetched: with the code "offline" or "download". */
const failedFetch = (what, e) => Object.assign(new Error(`${what} could not be fetched: ${e?.message}`), { code: NO_CONNECTION.test(`${e?.message} ${e?.cause?.code}`) ? "offline" : "download" });

/** Written beside its place, and moved there only when all of it is right. `stop`: a signal; `stuck`: ms without a byte; `onBytes` is told how many are here. */
async function fetchFile({ name, url, size: whole, sha256, to, stop, stuck, onBytes, fetch = (...a) => require("electron").net.fetch(...a) }) {
  const part = `${to}.${process.pid}.part`;
  const quiet = new AbortController();
  let timer;
  const heard = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(new Error("no answer")), stuck); };
  let out;
  try {
    heard();
    const answer = await fetch(url, { signal: AbortSignal.any([quiet.signal, stop]) });
    if (!answer.ok || !answer.body) throw new Error(`HTTP ${answer.status}`);
    out = await fs.promises.open(part, "w");
    const hash = createHash("sha256");
    let size = 0;
    for await (const bytes of answer.body) {
      heard();
      size += bytes.length;
      if (size > whole) break; // not the file that was asked for
      hash.update(bytes);
      await out.writeFile(bytes);
      onBytes(size);
    }
    if (size !== whole || hash.digest("hex") !== sha256) throw new Error(`${name} came out wrong`);
    await out.sync();
    await out.close();
    out = null;
    await fs.promises.rename(part, to);
  } finally {
    clearTimeout(timer);
    await out?.close().catch(() => {});
    await fs.promises.rm(part, { force: true }).catch(() => {});
  }
}

module.exports = { failedFetch, fetchFile };
