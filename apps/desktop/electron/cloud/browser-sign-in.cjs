// Signing in to a server of the person's own in their browser (apps/web/src/app/sign-in/mac/page.tsx), whichever way its team signs in. The page
// sends a one-time code back to an address on this computer that is open only while somebody signs in, and the code is worth nothing without the
// word this app keeps (PKCE, as RFC 8252 has it for apps). What comes of it is the same session a password gives (password-session.cjs).

const crypto = require("node:crypto");
const http = require("node:http");
const { ask, read, FAR } = require("./password-session.cjs");

/** The browser may be left open; the app stops waiting. */
const WAIT = 15 * 60_000;
const LONG = 20_000;
const same = (a, b) => { const [x, y] = [a, b].map((t) => Buffer.from(t)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/**
 * `{ done, cancel }`. `done`: what `createPasswordSession` starts with, null when it was given up, or a failure that says what to tell the person.
 * `front()` brings the app forward once the browser is done.
 */
function signInWithBrowser({ server, device, openLink, front = () => {}, fetch = globalThis.fetch, wait = WAIT }) {
  const verifier = crypto.randomBytes(32).toString("base64url"), state = crypto.randomBytes(32).toString("base64url");
  let settle, fail, used = false, given = false;
  const done = new Promise((yes, no) => { settle = yes; fail = no; });

  async function trade(code) {
    let res, body;
    try {
      res = await fetch(`${server.appUrl}/api/session/mac`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(LONG),
        headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ code, verifier, device }),
      });
      body = await res.json().catch(() => null);
    } catch { throw new Error(FAR); }
    if (!res.ok || typeof body?.session !== "string") throw new Error(typeof body?.error === "string" && body.error.length < 200 ? body.error : FAR);
    const first = await read(fetch, server, body.session).catch(() => null);
    // Given up meanwhile, or of no use: nobody has this session, so it ends.
    if (!first || given) await ask(fetch, server, "DELETE", { session: body.session }).catch(() => {});
    if (!first) throw new Error(FAR);
    return { session: body.session, first };
  }

  const door = http.createServer((req, res) => {
    let asked; try { asked = new URL(req.url, "http://127.0.0.1"); } catch { return void res.writeHead(400, { connection: "close" }).end(); }
    const code = asked.searchParams.get("code") || "";
    // An old tab, or another program: it must not end the sign-in that is really under way.
    if (req.method !== "GET" || asked.pathname !== "/" || used || !code || !same(asked.searchParams.get("state") || "", state)) return void res.writeHead(404, { connection: "close" }).end();
    used = true;
    // The browser goes on to the server's own page, so that the code does not stay in its address.
    const go = (end) => res.writeHead(302, { location: `${server.appUrl}/sign-in/mac?end=${end}`, "cache-control": "no-store", connection: "close" }).end();
    trade(code).then((opened) => { go(given ? "out" : "in"); settle(opened); }, (e) => { go("out"); fail(e); }).finally(() => { if (!given) front(); });
  });
  door.once("error", () => fail(new Error("Signing in could not start. Try again.")));
  const timer = setTimeout(() => { given = true; fail(new Error("Nobody finished signing in, so the app stopped waiting. Try again.")); }, wait);
  timer.unref?.();
  door.listen(0, "127.0.0.1", () => {
    if (given) return;
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    openLink(`${server.appUrl}/sign-in/mac?${new URLSearchParams({ challenge, port: String(door.address().port), state })}`);
  });
  return { done: done.finally(() => { clearTimeout(timer); door.close(); }), cancel() { given = true; settle(null); } };
}

module.exports = { signInWithBrowser };
