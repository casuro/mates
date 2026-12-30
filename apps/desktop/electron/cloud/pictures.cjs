// Pictures from the web, small and as text: the window loads nothing from the web itself.

const { safe } = require("./servers.cjs");

const AT_ONCE = 6, KEEP = 500, MOST = 1_000_000, AGAIN = 60_000;

/** Clerk draws a picture for whoever has none, and says so in its address. The window's own letter is shown instead. */
function generated(from) {
  try {
    const url = new URL(from);
    return url.hostname === "img.clerk.com" && JSON.parse(Buffer.from(url.pathname.slice(1), "base64url").toString()).type === "default";
  } catch { return false; }
}
const real = (from) => Boolean(from) && !generated(from);

/** `read(from)` gives a picture as a data address, or null; `now(from)` only what has been read, and asks for the rest: `on()` is called when more has come. */
function createPictures({ fetch, on = () => {} }) {
  const kept = new Map(); // address -> { done: promise, data }
  const waiting = [];
  let running = 0;

  async function load(from) {
    try {
      const url = new URL(from);
      if (!safe(url.href)) return null;
      url.searchParams.set("width", "96"); // Clerk makes it that size
      const res = await fetch(url.href, { signal: AbortSignal.timeout(15_000) }), type = res.headers.get("content-type")?.split(";")[0];
      if (!res.ok || !/^image\/(png|jpeg|webp|gif)$/.test(type) || Number(res.headers.get("content-length")) > MOST) return null;
      const bytes = Buffer.from(await res.arrayBuffer());
      return bytes.length > MOST ? null : `data:${type};base64,${bytes.toString("base64")}`;
    } catch { return null; } // the window draws their letters instead
  }
  function next() {
    while (running < AT_ONCE && waiting.length) { running++; void waiting.shift()().finally(() => { running--; next(); }); }
  }
  function entry(from) {
    const known = kept.get(from);
    if (known) return known;
    if (kept.size >= KEEP) kept.delete(kept.keys().next().value);
    const e = { data: null };
    e.done = new Promise((resolve) => waiting.push(async () => {
      e.data = await load(from);
      resolve(e.data);
      if (e.data) on();
      else setTimeout(() => { if (kept.get(from) === e) kept.delete(from); }, AGAIN).unref?.(); // one that failed may be asked for again later
    }));
    kept.set(from, e);
    next();
    return e;
  }
  return {
    read: (from) => (real(from) ? entry(from).done : Promise.resolve(null)),
    now: (from) => (real(from) ? entry(from).data : null),
    /** Waits for these a little: a list may be shown without the slowest. */
    ready: (list) => Promise.race([Promise.all(list.filter(real).map((from) => entry(from).done)), new Promise((r) => setTimeout(r, 3000).unref?.())]),
    forget() { kept.clear(); },
  };
}

module.exports = { createPictures, real };
