// A lesson that somebody shared (lessons.cjs), by its link: <server>/lesson/<token> for people, and the same at <server>/api/lesson/<token> for this app.
// Anybody may read it there, signed in or not. What it says is a stranger's, so it is only ever shown, until the person adds it.

const { CLOUD, safe } = require("./servers.cjs");
const { readLesson, stepsOf } = require("../lessons.cjs");

const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const LONGEST = 2000; // characters of a link
const LARGEST = 200_000; // bytes of an answer: the longest lesson there is, and then some
const WAIT = 15_000;
const NOT_OPENED = "The lesson could not be opened. Check your connection and try again.";

/**
 * What an address the system handed to the app asks for, or null when it is about something else:
 *   <scheme>://lesson?link=...   { link }, one that somebody shared
 *   <scheme>://lesson?key=...    { key }, one of the person's own, from the web app
 */
function lessonIn(address, scheme) {
  let u; try { u = new URL(address); } catch { return null; }
  if (u.protocol !== `${scheme}:` || u.host !== "lesson" || !["", "/"].includes(u.pathname)) return null;
  const link = u.searchParams.get("link"), key = u.searchParams.get("key");
  return link === null && key !== null ? { key } : { link: link ?? "" };
}

/** A link as { origin, token }, when it leads to a lesson on one of `servers`. Else an error for the person. */
function readLink(text, servers) {
  const said = String(text ?? "").trim();
  let u; try { u = new URL(said); } catch { /* not an address */ }
  const token = u && /^\/lesson\/([^/]+)$/.exec(u.pathname)?.[1];
  if (!token || !TOKEN.test(token) || said.length > LONGEST || u.username || u.password || !safe(u.href)) throw new Error("This is not a link to a lesson.");
  if (!servers.some((s) => new URL(s).origin === u.origin)) throw new Error("This lesson is on a server that this app is not connected to.");
  return { origin: u.origin, token };
}

/** The whole answer, or null as soon as it is longer than any lesson. */
async function readSmall(res) {
  const parts = [], reader = res.body?.getReader();
  for (let size = 0; reader; ) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.byteLength) > LARGEST) { void reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** `appUrl`: () => the server this app is connected to. `hosted`: the hosted service, whose links open everywhere. */
function createLessonLinks({ appUrl, fetch = globalThis.fetch, hosted = CLOUD.appUrl, wait = WAIT }) {
  const read = (link) => readLink(link, [hosted, appUrl()]);
  return {
    tokenOf: (link) => read(link).token,
    /** What a link leads to, with its steps, for the person to look at. Nothing is kept, and nothing of this app or its person is sent along. */
    async look(link) {
      const { origin, token } = read(link);
      let res, text;
      try {
        res = await fetch(`${origin}/api/lesson/${token}`, { redirect: "error", credentials: "omit", cache: "no-store", headers: { accept: "application/json" }, signal: AbortSignal.timeout(wait) });
        text = res.ok ? await readSmall(res) : "";
      } catch { throw new Error(NOT_OPENED); }
      if (res.status === 404) throw new Error("This lesson is no longer shared.");
      if (!res.ok) throw new Error(NOT_OPENED);
      let said = null; try { said = JSON.parse(text); } catch { /* not a lesson */ }
      const found = readLesson(said);
      return { ...found, steps: stepsOf(found.body).steps.map((s) => s.do) };
    },
  };
}

module.exports = { createLessonLinks, lessonIn, readLink, TOKEN };
