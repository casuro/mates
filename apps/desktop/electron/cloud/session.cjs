// Who is signed in, and the tokens that prove it. The way the iPhone app does it (Clerk's hosted sign-in, with PKCE): Clerk makes
// a sign-in address, the person opens it in their own browser, and Clerk sends them back to this app with a word that only the
// app that asked can use. What is kept is one token, encrypted by the Keychain's key, in `file`. No Electron here: tests run it.
//
// A sign-in is not over because Clerk refused once. Clerk's own libraries ask it for the client again before they believe it, and
// send nothing with an old token while a phone sleeps, since the refusal ended sign-ins that were good (clerk-js, handleUnauthenticated
// and Session.ts). Here: nothing is asked while the Mac sleeps, a refusal around a sleep counts for nothing, and any other
// is held against the client itself, twice and minutes apart.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { clerkUrl } = require("./servers.cjs");

/**
 * The address Clerk sends the person back to. It is the iPhone app's, which Clerk's list of allowed addresses already has. For one of
 * this app's own, add `ai.casuro.mates.desktop://callback` to that list and change this line and `protocols` in package.json.
 */
const SCHEME = "ai.casuro.app";
const BACK = `${SCHEME}://callback`;
/** The browser may be left open: an address Clerk made is good for half an hour, and the app stops waiting before that. */
const WAIT = 15 * 60_000;

/**
 * All in milliseconds. `steady`: a Mac also wakes by itself, for a few seconds and with hardly a connection, and nothing is asked until it has
 * been up this long. `around`: after a wake, a refusal counts for nothing for this long. `checks`: how long after a refusal the client
 * is looked at, and then again; the sign-in is over when every look says so. `tick`: how often it is seen whether the Mac is up.
 */
const PACE = { steady: 5000, around: 30_000, checks: [30_000, 120_000], tick: 1000 };
const TICKS = 60; // seen up this often without a word of a wake: it is up
const LONG = 20_000; // a request; one that took longer went through a sleep
const LATE = 10_000;
const HOUR = 3_600_000;

const random = () => crypto.randomBytes(32).toString("hex");
const expiry = (jwt) => { try { return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).exp * 1000; } catch { return 0; } };
/** Which client a client token is of; null when it does not say. */
const clientOf = (jwt) => { try { const { id } = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()); return typeof id === "string" ? id : null; } catch { return null; } };
/** For the log: what Clerk answered, and nothing it wrote for a person. */
const answerOf = (e) => `${e.status} ${/^[\w-]{1,60}$/.test(e.code || "") ? e.code : "without a code"}`;

class ClerkError extends Error {
  constructor(status, code, words) { super(words || "The sign-in server did not answer as expected."); this.status = status; this.code = code; }
}

/** `on.changed()`: signed in, out, or busy with it. `openLink(url)` opens the person's own browser. `log(line)` keeps a line for later: never a token or a person. */
function createSession({ server, file, secrets, openLink, on = {}, log = (line) => console.error(`[mates] ${line}`), fetch = globalThis.fetch, now = Date.now, wait = WAIT, pace = PACE }) {
  const base = `${clerkUrl(server.clerkKey)}/v1`;
  let kept = read(); // { server, client, id, user } once signed in
  let pending = null; // the sign-in the person is in the middle of
  const tokens = new Map(); // template -> { jwt, until }, and what is being asked for
  const asking = new Map();
  const lines = new WeakMap(); // holder -> its last request: one at a time
  let asleep = false, wokeAt = -Infinity, nights = 0; // `nights` counts every sleep and wake
  let doubt = null; // { gone, timer } since a refusal, until the sign-in proved good or over
  let unkept = false;

  const logged = new Map();
  /** The same line once an hour at most: whoever is refused asks again and again. */
  function note(line) { if (now() - (logged.get(line) ?? -Infinity) < HOUR) return; logged.set(line, now()); log(line); }

  function read() {
    let locked; try { locked = fs.readFileSync(file, "utf8"); } catch { return null; } // none
    // One made on another server is none of this server's business.
    try { const was = JSON.parse(secrets.decrypt(locked)); return was.server === server.clerkKey ? was : null; } catch { log("the kept sign-in could not be read"); return null; } // the Keychain, or another computer's
  }
  function keep(next) {
    kept = next;
    unkept = false;
    try {
      if (!next) return fs.rmSync(file, { force: true });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, secrets.encrypt(JSON.stringify(next)), { mode: 0o600, flush: true });
      fs.renameSync(`${file}.tmp`, file);
    } catch (e) { unkept = Boolean(next); note(`the sign-in could not be kept: ${e.message}`); } // still good until the app closes, and tried again with the next answer
  }

  // ---- asleep and awake ----

  const pause = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); });
  /** The Mac goes to sleep: nothing more is asked, and what was refused so far counts for nothing. */
  function suspend() { asleep = true; nights++; if (doubt) doubt.gone = 0; }
  /** It is up. What was good before is asked for anew. */
  function resume() { asleep = false; nights++; wokeAt = now(); tokens.clear(); if (doubt) doubt.gone = 0; }
  async function steady() {
    for (let n = 0; asleep || (now() - wokeAt < pace.steady); n++) {
      if (n >= TICKS) { if (asleep) resume(); return; }
      await pause(pace.tick);
    }
  }

  /**
   * One request to Clerk as `holder`, whose token Clerk may change with any answer. One after the other: with two on their way, the second could
   * go out with a token the first had just replaced, or its answer come first and an older token be kept last.
   */
  function ask(holder, ...what) {
    const turn = (lines.get(holder) || Promise.resolve()).then(() => request(holder, ...what));
    lines.set(holder, turn.catch(() => {}));
    return turn;
  }
  async function request(holder, method, where, fields) {
    if (holder === kept) await steady();
    const night = nights, began = now();
    const res = await fetch(`${base}${where}${where.includes("?") ? "&" : "?"}_is_native=1`, {
      method, redirect: "error", signal: AbortSignal.timeout(LONG),
      headers: { authorization: holder.client || "", ...(fields ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      ...(fields ? { body: new URLSearchParams(fields).toString() } : {}),
    });
    // Before the rest of the answer, which a sleep may cut off.
    const next = res.headers.get("authorization");
    if (next && next !== holder.client && isOurs(holder, next, res.ok)) { holder.client = next; if (holder === kept) keep(kept); } else if (unkept && holder === kept) keep(kept);
    const body = await res.json().catch(() => null);
    // The Mac slept, or had only just woken: such an answer is no proof of anything.
    const shaky = nights !== night || now() - wokeAt < pace.around || now() - began > LONG + 5000;
    if (!res.ok) throw Object.assign(new ClerkError(res.status, body?.errors?.[0]?.code, body?.errors?.[0]?.long_message), { shaky });
    return { body, shaky };
  }
  /** To a token it does not take, Clerk may answer with one of a new client that nobody is signed in to. That one must not take the place of the kept one. */
  function isOurs(holder, next, ok) {
    if (!holder.id) return true; // still signing in
    const had = clientOf(holder.client), has = clientOf(next);
    return had && has ? had === has : ok;
  }

  // ---- signing in ----

  /** Ends the sign-in under way: `error` is what to tell the person, and nothing when they gave it up themselves. */
  function settle(mine, error) {
    if (pending !== mine) return;
    clearTimeout(mine.timer);
    pending = null;
    if (error) mine.reject(error); else mine.resolve();
    on.changed?.();
  }

  /** Resolves once signed in, or once given up (`signOut`, or a second `signIn`): `signedIn()` says which. */
  function signIn() {
    if (pending) settle(pending);
    const mine = { holder: { client: "" }, state: random(), verifier: random() };
    pending = mine;
    const over = new Promise((resolve, reject) => { mine.resolve = resolve; mine.reject = reject; });
    mine.timer = setTimeout(() => settle(mine, new Error("Nobody finished signing in, so the app stopped waiting. Try again.")), wait);
    mine.timer.unref?.();
    on.changed?.();
    void (async () => {
      await ask(mine.holder, "PUT", "/client");
      const { body: made } = await ask(mine.holder, "POST", "/client/hosted_auth", {
        redirect_url: BACK, mode: "sign-in", state: mine.state,
        code_challenge: crypto.createHash("sha256").update(mine.verifier).digest("base64url"),
      });
      const url = made?.response?.url;
      if (!/^https:\/\//.test(url || "")) throw new ClerkError(0);
      if (pending === mine) openLink(url);
    })().catch((e) => settle(mine, new Error(e instanceof ClerkError ? `Signing in could not start. ${e.message}` : "Signing in could not start. Check your connection and try again.")));
    return over;
  }

  /** An address the system handed to the app. True when it was the sign-in coming back, wanted or not. */
  function openUrl(address) {
    let url; try { url = new URL(address); } catch { return false; }
    if (url.protocol !== `${SCHEME}:` || url.host !== "callback") return false;
    const mine = pending, said = (name) => url.searchParams.get(name) || "";
    // An old tab, or another program's link: it must not end the sign-in that is really under way.
    if (!mine || mine.back || said("state") !== mine.state) return true;
    mine.back = true;
    void (async () => {
      const id = said("created_session_id"), nonce = said("rotating_token_nonce");
      if (!id || !nonce) throw new ClerkError(0);
      const { body } = await ask(mine.holder, "POST", "/client?_method=GET", { rotating_token_nonce: nonce, code_verifier: mine.verifier });
      const session = body?.response?.sessions?.find((s) => s.id === id), u = session?.user;
      if (!u) throw new ClerkError(0);
      if (pending !== mine) return;
      const email = u.email_addresses?.find((e) => e.id === u.primary_email_address_id) || u.email_addresses?.[0];
      trust();
      tokens.clear();
      asking.clear();
      keep({ server: server.clerkKey, client: mine.holder.client, id, user: { id: u.id, firstName: u.first_name || null, lastName: u.last_name || null, email: email?.email_address || "", picture: u.image_url || null } });
      settle(mine);
    })().catch((e) => settle(mine, new Error(e instanceof ClerkError ? "Signing in did not finish. Try again." : "Signing in did not finish. Check your connection and try again.")));
    return true;
  }

  /** Gives up a sign-in under way, and nothing else. */
  function cancel() { if (pending) settle(pending); }
  /** Also gives up a sign-in under way. The computer forgets at once; Clerk is told when it can be reached. */
  async function signOut() {
    cancel();
    const was = kept;
    if (!was) return;
    forget();
    await ask(was, "POST", `/client/sessions/${was.id}/remove`).catch(() => {});
  }
  function forget() { trust(); keep(null); tokens.clear(); asking.clear(); on.changed?.(); }

  // ---- whether it is over ----

  function trust() { clearTimeout(doubt?.timer); doubt = null; }
  /** Clerk refused a token. */
  function suspect(e) {
    if (e.shaky) return note(`Clerk refused a token around a sleep (${answerOf(e)}): asked again later`);
    if (!e.code) return note(`a token was refused, and not by Clerk (${e.status}): asked again later`); // a network that answers for others
    note(`Clerk refused a token (${answerOf(e)}): looking whether the sign-in is over`);
    if (doubt) return;
    doubt = { gone: 0, timer: null };
    later(doubt);
  }
  function later(mine) {
    const ms = pace.checks[Math.min(mine.gone, pace.checks.length - 1)], due = now() + ms;
    // Much too late: the Mac slept, and nobody said so.
    mine.timer = setTimeout(() => { if (now() - due > LATE) resume(); void check(mine); }, ms);
    mine.timer.unref?.();
  }
  /** Asks the client itself. Only as many clear answers as there are `checks`, one after the other, end the sign-in. */
  async function check(mine) {
    if (doubt !== mine) return;
    const { is, why } = await look(kept);
    if (doubt !== mine) return; // a token was given after all, or the person signed out
    if (is === "there") { trust(); return note(`the sign-in is still good (${why})`); }
    mine.gone = is === "gone" ? mine.gone + 1 : 0;
    if (mine.gone < pace.checks.length) { note(is === "gone" ? `the sign-in looks over (${why}): looking once more` : `whether the sign-in is over is not known (${why}): looking again later`); return later(mine); }
    log(`the sign-in ended by itself (${why})`);
    forget();
  }
  async function look(mine) {
    try {
      const { body, shaky } = await ask(mine, "GET", "/client");
      if (shaky) return { is: "unknown", why: "around a sleep" };
      if (!body || !("response" in body)) return { is: "unknown", why: "200, and not Clerk's answer" };
      const status = body.response?.sessions?.find((s) => s.id === mine.id)?.status ?? null, listed = body.response?.sessions?.some((s) => s.id === mine.id);
      return { is: listed && (!status || status === "active" || status === "pending") ? "there" : "gone", why: `200, session ${!listed ? "not listed" : /^\w{1,20}$/.test(status || "") ? status : "listed"}` };
    } catch (e) {
      if (!(e instanceof ClerkError)) return { is: "unknown", why: "no answer" };
      return { is: !e.shaky && e.code && (e.status === 401 || e.status === 404 || e.code === "client_not_found") ? "gone" : "unknown", why: answerOf(e) };
    }
  }

  // ---- tokens ----

  /** A token good for a while yet, or null when nobody is signed in any more. Waits while the Mac sleeps. Fails when Clerk cannot be reached, or refuses and it is not known yet what that means. */
  async function token(template = "", fresh = false) {
    const mine = kept;
    if (!mine) return null;
    const had = tokens.get(template);
    if (!fresh && had && had.until > now()) return had.jwt;
    if (!asking.has(template)) {
      const asked = ask(mine, "POST", `/client/sessions/${mine.id}/tokens${template ? `/${template}` : ""}`).then(({ body }) => {
        const jwt = body?.jwt || body?.response?.jwt;
        if (!jwt) throw new ClerkError(0);
        if (kept === mine) { tokens.set(template, { jwt, until: expiry(jwt) - 10_000 }); if (doubt) { trust(); note("the sign-in is still good (a token was given)"); } }
        return jwt;
      }, (e) => {
        if ((e.status !== 401 && e.status !== 404) || kept !== mine) throw e;
        // A kind of token the server does not have is a 404 as well: the plain one tells the two apart, and says what is wrong.
        if (template) return token("", true).then((alive) => { if (alive) { note(`Clerk refused one kind of token (${answerOf(e)}), and gives the plain one`); throw e; } return null; });
        suspect(e);
        throw e;
      }).finally(() => { if (asking.get(template) === asked) asking.delete(template); });
      asking.set(template, asked);
    }
    return asking.get(template);
  }

  return { signIn, signOut, cancel, openUrl, token, suspend, resume, signedIn: () => Boolean(kept), busy: () => Boolean(pending), user: () => kept?.user || null };
}

module.exports = { createSession, SCHEME, BACK };
