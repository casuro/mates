// Signed in to a server of the person's own, in the browser (browser-sign-in.cjs) or with an email and its password (apps/web/src/app/api/session/route.ts). It has the shape of session.cjs,
// and nothing else here knows which of the two it is. The password is sent once and never kept. What is kept is the session the server answers
// with, encrypted by the Keychain's key, in `file`: signing out ends it, and so does another password on the server.

const fs = require("node:fs");
const path = require("node:path");
const { keyOf } = require("./servers.cjs");

const LONG = 20_000;
const FAR = "The server did not answer. Check the address and your connection.";

const ask = (fetch, server, method, { session, body } = {}) => fetch(`${server.appUrl}/api/session`, {
  method, redirect: "error", signal: AbortSignal.timeout(LONG),
  headers: { accept: "application/json", ...(session ? { authorization: `Bearer ${session}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const said = (res) => res.json().catch(() => null);

/** The token of a session and who it is for; null when the server says the session is over. Fails when it does not say. */
async function read(fetch, server, session) {
  const res = await ask(fetch, server, "GET", { session }), body = await said(res);
  // Only the server's own word ends it: something in between may answer 401 as well.
  if (res.status === 401 && body?.error === "signed_out") return null;
  if (!res.ok || typeof body?.token !== "string" || typeof body.user?.id !== "string") throw new Error(FAR);
  return body;
}

/** Signs in, as the `device` of that name: what `createPasswordSession` is then given to start with. Fails with what to tell the person. */
async function openSession(server, { email, password }, device, fetch = globalThis.fetch) {
  let opened, first;
  try {
    const res = await ask(fetch, server, "POST", { body: { email: String(email).trim(), password: String(password), keep: "token", device } }), body = await said(res);
    if (!res.ok) throw Object.assign(new Error(typeof body?.error === "string" && body.error.length < 200 ? body.error : FAR), { told: true });
    opened = body?.session;
    first = typeof opened === "string" ? await read(fetch, server, opened) : null;
  } catch (e) { throw e.told ? e : new Error(FAR); }
  if (!first) throw new Error(FAR);
  return { session: opened, first };
}

function createPasswordSession({ server, file, secrets, opened, on = {}, log = (line) => console.error(`[mates] ${line}`), fetch = globalThis.fetch, now = Date.now }) {
  let token = null, asking = null;
  let kept = opened ? null : load(); // { server, session, user } once signed in
  if (opened) {
    const { id, firstName, lastName, email } = opened.first.user;
    keep({ server: keyOf(server), session: opened.session, user: { id, firstName: firstName || null, lastName: lastName || null, email: email || "", picture: null } });
    token = opened.first;
  }

  function load() {
    let locked; try { locked = fs.readFileSync(file, "utf8"); } catch { return null; } // none
    try { const was = JSON.parse(secrets.decrypt(locked)); return was.server === keyOf(server) && was.session ? was : null; } catch { log("the kept sign-in could not be read"); return null; }
  }
  function keep(next) {
    kept = next;
    try {
      if (!next) return fs.rmSync(file, { force: true });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, secrets.encrypt(JSON.stringify(next)), { mode: 0o600, flush: true });
      fs.renameSync(`${file}.tmp`, file);
    } catch (e) { log(`the sign-in could not be kept: ${e.message}`); } // still good until the app closes
  }
  function forget() { keep(null); token = asking = null; on.changed?.(); }

  /** For the web app, the session itself; `template` "convex": a token good for a while yet. Null when nobody is signed in any more. Fails when the server cannot be reached. */
  async function give(template = "", fresh = false) {
    const mine = kept;
    if (!mine) return null;
    if (!template) return mine.session;
    if (!fresh && token && token.expiresAt - 60_000 > now()) return token.token;
    asking ??= read(fetch, server, mine.session).then((next) => {
      if (kept !== mine) return null;
      if (!next) { log("the server ended the sign-in"); forget(); return null; }
      token = next;
      return next.token;
    }).finally(() => { asking = null; });
    return asking;
  }

  /** The computer forgets at once; the server is told when it can be reached. */
  async function signOut() {
    const was = kept;
    if (!was) return;
    forget();
    await ask(fetch, server, "DELETE", { session: was.session }).catch(() => {});
  }

  return {
    /** An older server has no page to open: the email and password are typed in Settings > Servers. The others are index.cjs's to open. */
    signIn: async () => { throw new Error("Enter your email and password in Settings > Servers."); },
    signOut, cancel() {}, openUrl: () => false, token: give, suspend() {}, resume() { token = null; },
    signedIn: () => Boolean(kept), busy: () => false, user: () => kept?.user || null,
  };
}

module.exports = { createPasswordSession, openSession, ask, read, FAR };
