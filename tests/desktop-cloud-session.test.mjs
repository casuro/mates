// When a sign-in is over, and when it only looks so (apps/desktop/electron/cloud/session.cjs). The Clerk here gives client tokens as the real
// one does: a client's id and a part that may change with any answer, after which the one before is refused.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSession } from "../apps/desktop/electron/cloud/session.cjs";
import { createLog, MOST } from "../apps/desktop/electron/log.cjs";
import { SERVER, until } from "./desktop-cloud-server.mjs";
import { quickClock } from "./desktop-quick-clock.mjs";

quickClock();
const secrets = { encrypt: (t) => `locked:${Buffer.from(t).toString("base64")}`, decrypt: (kept) => Buffer.from(kept.replace("locked:", ""), "base64").toString() };
const jwt = (body) => `h.${Buffer.from(JSON.stringify(body)).toString("base64url")}.s`;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PACE = { steady: 20, around: 40, checks: [30, 30], tick: 2 };
let dir, c, lines, all;

function standInClerk() {
  const s = { asked: [], good: {}, status: "active", alive: true, turns: false, refuse: null, answer: null, before: null, clients: 0, given: 0 };
  const issue = (id) => { const t = jwt({ id, rotating_token: `r${++s.given}` }); s.good[id] = t; return t; };
  const idOf = (t) => { try { return JSON.parse(Buffer.from(t.split(".")[1], "base64url")).id; } catch { return null; } };
  s.fetch = async (input, init) => {
    const url = new URL(input), had = init.headers.authorization, id = idOf(had), what = `${init.method} ${url.pathname.replace("/v1", "")}`, fields = new URLSearchParams(init.body || "");
    s.asked.push(what);
    await s.before?.(what);
    const special = s.answer?.(what);
    if (special) return special;
    if (init.method === "PUT") return json({ response: { sessions: [] } }, 200, { authorization: issue(`client_${++s.clients}`) });
    // A token it does not know, or one it has replaced: a new client, that nobody is signed in to.
    if (s.good[id] !== had) { const other = issue(`client_${++s.clients}`); return init.method === "GET" ? json({ response: null }, 200, { authorization: other }) : json({ errors: [{ code: "authentication_invalid" }] }, 401, { authorization: other }); }
    const turned = s.turns ? { authorization: issue(id) } : {};
    if (url.pathname === "/v1/client/hosted_auth") { s.hosted = Object.fromEntries(fields); return json({ response: { url: "https://accounts.test/sign-in" } }, 200, turned); }
    if (what === "POST /client") {
      if (createHash("sha256").update(fields.get("code_verifier")).digest("base64url") !== s.hosted.code_challenge) return json({ errors: [{ code: "x" }] }, 400);
      return json({ response: { sessions: [{ id: "sess_1", status: "active", user: { id: "user_1", first_name: "Ada", email_addresses: [{ id: "e", email_address: "ada@example.com" }] } }] } }, 200, { authorization: issue(id) });
    }
    if (s.refuse && what.includes("/tokens")) return json({ errors: [{ code: s.refuse[1], long_message: "ada@example.com is out" }] }, s.refuse[0], turned);
    if (what === "GET /client") return json({ response: { sessions: s.alive ? [{ id: "sess_1", status: s.status }] : [] } }, 200, turned);
    if (!s.alive) return json({ errors: [{ code: "resource_not_found" }] }, 404, turned);
    if (what.endsWith("/remove")) { s.alive = false; return json({ response: {} }); }
    return json({ jwt: jwt({ n: ++s.given, exp: Math.floor(Date.now() / 1000) + 60 }) }, 200, turned);
  };
  return s;
}
const make = (more = {}) => { const s = createSession({ server: SERVER, file: path.join(dir, "session"), secrets, openLink: () => { c.opened = true; }, log: (l) => lines.push(l), fetch: c.fetch, pace: PACE, ...more }); all.push(s); return s; };
async function signedIn(more) {
  const mine = make(more), done = mine.signIn();
  await until(() => c.opened);
  mine.openUrl(`ai.casuro.app://callback?${new URLSearchParams({ state: c.hosted.state, created_session_id: "sess_1", rotating_token_nonce: "n" })}`);
  await done;
  c.asked.length = 0;
  return mine;
}
const looks = () => c.asked.filter((a) => a === "GET /client").length;
const kept = () => JSON.parse(secrets.decrypt(fs.readFileSync(path.join(dir, "session"), "utf8")));

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-session-")); c = standInClerk(); lines = []; all = []; });
afterEach(async () => { for (const s of all) await s.signOut().catch(() => {}); fs.rmSync(dir, { recursive: true, force: true }); });

for (const [status, code] of [[401, "authentication_invalid"], [401, "signed_out"], [404, "resource_not_found"]]) {
  test(`one refusal, ${status} ${code}, does not end a sign-in that is good`, async () => {
    const mine = await signedIn();
    c.refuse = [status, code];
    await expect(mine.token("convex", true)).rejects.toThrow();
    expect(mine.signedIn()).toBe(true);
    c.refuse = null;
    expect(await mine.token("convex", true)).toBeTruthy();
    await sleep(35);
    expect([mine.signedIn(), looks()]).toEqual([true, 0]); // the token itself was the proof
    expect(lines.join("\n")).toContain(`${status} ${code}`);
  });
}

test("a refusal that goes on is held against the client, which says that the session is there", async () => {
  const mine = await signedIn();
  c.refuse = [401, "authentication_invalid"];
  await expect(mine.token()).rejects.toThrow();
  await until(() => looks() === 1);
  await sleep(35);
  expect([mine.signedIn(), looks()]).toEqual([true, 1]);
  expect(lines.at(-1)).toBe("the sign-in is still good (200, session active)");
});

for (const [name, over, why] of [["removed on another device", () => { c.alive = false; }, "session not listed"], ["run out", () => { c.status = "expired"; c.refuse = [401, "signed_out"]; }, "session expired"]]) {
  test(`a session that is ${name} ends the sign-in after two looks, and says why`, async () => {
    let changes = 0;
    const mine = await signedIn({ on: { changed: () => changes++ } }), had = changes;
    over();
    await expect(mine.token("convex", true)).rejects.toThrow();
    await until(() => looks() === 1);
    expect(mine.signedIn()).toBe(true);
    await until(() => !mine.signedIn());
    expect([looks(), changes - had, await mine.token()]).toEqual([2, 1, null]);
    expect(fs.existsSync(path.join(dir, "session"))).toBe(false);
    expect(lines.at(-1)).toBe(`the sign-in ended by itself (200, ${why})`);
    expect(lines.join("\n")).not.toMatch(/ada|@|h\.[\w-]+\.s|sess_1|user_1/i);
  });
}

test("signing out forgets the sign-in, and Clerk is told with the token it gave last", async () => {
  c.turns = true;
  const mine = await signedIn();
  const asked = mine.token();
  await mine.signOut();
  await asked.catch(() => {});
  expect([mine.signedIn(), c.alive]).toEqual([false, false]);
});

test("two requests at once go out one after the other, each with the token the one before brought", async () => {
  c.turns = true;
  const mine = await signedIn();
  let n = 0;
  c.before = () => sleep([5, 0][n++ % 2]); // the first is the slower
  expect((await Promise.all([mine.token("convex", true), mine.token("", true)])).every(Boolean)).toBe(true);
  expect(kept().client).toBe(c.good.client_1);
  await mine.token("convex", true);
  expect([mine.signedIn(), lines]).toEqual([true, []]);
});

test("the token of a new, empty client never takes the place of the kept one", async () => {
  const mine = await signedIn(), had = kept().client, good = c.good.client_1;
  c.good.client_1 = "another for a moment"; // it does not know ours, and answers with a new client's
  await expect(mine.token()).rejects.toThrow();
  expect(kept().client).toBe(had);
  c.good.client_1 = good;
  expect(await mine.token()).toBeTruthy();
  expect(mine.signedIn()).toBe(true);
});

test("a new token is kept before the rest of the answer, which may never come", async () => {
  const mine = await signedIn();
  c.answer = (what) => { if (!what.includes("/tokens")) return null; const next = jwt({ id: "client_1", rotating_token: "last" }); c.good.client_1 = next; return new Response(new ReadableStream({ start: (s) => s.error(new Error("asleep")) }), { headers: { authorization: next } }); };
  await expect(mine.token()).rejects.toThrow();
  c.answer = null;
  expect(kept().client).toBe(c.good.client_1);
  expect(await mine.token()).toBeTruthy();
});

test("nothing is asked while the Mac sleeps or has only just woken, and then a fresh token is", async () => {
  let at = Date.now();
  const mine = await signedIn({ now: () => at }), first = await mine.token("convex");
  mine.suspend();
  let got = null;
  void mine.token("convex", true).then((t) => { got = t; });
  await sleep(15);
  expect([got, c.asked.length]).toEqual([null, 1]);
  mine.resume();
  await sleep(8);
  expect(c.asked.length).toBe(1);
  at += PACE.steady;
  await until(() => got);
  expect(got).not.toBe(first);
  expect(await mine.token("convex")).toBe(got);
});

test("the night of 25 December: refused in a wake of three seconds, asleep again, and still signed in", async () => {
  // Nobody says that the Mac woke or slept, and the timers that ran out meanwhile all fire late.
  let at = Date.now();
  const mine = await signedIn({ now: () => at });
  c.refuse = [401, "authentication_invalid"];
  await expect(mine.token("convex", true)).rejects.toThrow();
  at += 3_600_000;
  c.alive = false; // even what the client says in the first moments counts for nothing
  const clock = setInterval(() => { at += 5; }, 2);
  await until(() => looks() >= 1);
  expect(mine.signedIn()).toBe(true);
  c.alive = true; c.refuse = null;
  await until(() => lines.at(-1).includes("still good"));
  clearInterval(clock);
  expect(mine.signedIn()).toBe(true);
  expect(await mine.token("convex", true)).toBeTruthy();
});

test("a sleep between two looks starts them over, and a refusal just after a wake starts none", async () => {
  const mine = await signedIn({ pace: { ...PACE, around: 20, checks: [15, 40] } });
  c.alive = false;
  await expect(mine.token()).rejects.toThrow();
  await until(() => looks() === 1);
  mine.suspend(); mine.resume();
  await until(() => looks() === 2);
  expect(mine.signedIn()).toBe(true);
  await until(() => !mine.signedIn());
  expect(looks()).toBeGreaterThanOrEqual(3);

  c = standInClerk(); fs.rmSync(path.join(dir, "session"), { force: true });
  const other = await signedIn();
  c.refuse = [401, "signed_out"];
  other.suspend(); other.resume();
  await expect(other.token()).rejects.toThrow();
  c.refuse = null;
  await sleep(35);
  expect([other.signedIn(), looks()]).toEqual([true, 0]);
  expect(lines.at(-1)).toContain("around a sleep");
});

test("a network that answers for Clerk, a server in trouble and no answer end nothing", async () => {
  const mine = await signedIn({ pace: { ...PACE, checks: [5, 5] } });
  c.answer = () => new Response("<html>Sign in to the Wi-Fi</html>", { status: 401 });
  await expect(mine.token()).rejects.toThrow();
  await sleep(15);
  expect(looks()).toBe(0);
  c.alive = false;
  let n = 0;
  c.answer = (what) => { if (what !== "GET /client") return null; n++; if (n % 3 === 0) throw new TypeError("no connection"); return n % 3 === 1 ? new Response("<html>Hello</html>") : json({ errors: [{ code: "internal" }] }, 500); };
  await expect(mine.token()).rejects.toThrow();
  await until(() => n > 6);
  expect(mine.signedIn()).toBe(true);
});

test("a wake nobody told of does not hold it up for good", async () => {
  const mine = await signedIn({ pace: { ...PACE, tick: 0 } });
  mine.suspend();
  expect(await mine.token()).toBeTruthy(); // seen up sixty times over
});

test("a sign-in that cannot be written is written with the next answer, and one that cannot be read is said to be so", async () => {
  let locked = false;
  const mine = await signedIn({ secrets: { ...secrets, encrypt: (t) => { if (locked) throw new Error("The Keychain is not available."); return secrets.encrypt(t); } } });
  c.turns = locked = true;
  await mine.token();
  expect(kept().client).not.toBe(c.good.client_1);
  locked = c.turns = false;
  await mine.token("", true);
  expect(kept().client).toBe(c.good.client_1);
  lines.length = 0;
  const other = make({ secrets: { ...secrets, decrypt: () => { throw new Error("no"); } } });
  expect([other.signedIn(), lines, fs.existsSync(path.join(dir, "session"))]).toEqual([false, ["the kept sign-in could not be read"], true]);
});

test("the log is lines with their time, and does not grow for good", () => {
  const file = path.join(dir, "app.log"), log = createLog(file, () => new Date(0)), was = console.error;
  console.error = () => {};
  try { log("one\ntwo"); expect(fs.readFileSync(file, "utf8")).toBe("1970-01-01T00:00:00.000Z one two\n"); fs.writeFileSync(file, "x".repeat(MOST + 1)); log("three"); } finally { console.error = was; }
  expect(fs.readFileSync(file, "utf8")).toBe("1970-01-01T00:00:00.000Z three\n");
  expect(fs.existsSync(`${file}.old`)).toBe(true);
});
