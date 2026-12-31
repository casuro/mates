// A server of the person's own in the place of Mates Cloud (apps/desktop/electron/cloud/servers.cjs): found by its address, signed in to
// in the browser or with an email and its password (password-session.cjs), and never mixed with the one before.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { CLOUD, findServer, keptServer, keyOf } from "../apps/desktop/electron/cloud/servers.cjs";
import { GET } from "../apps/web/src/app/.well-known/mates.json/route.ts";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

const secrets = { encrypt: (t) => `locked:${Buffer.from(t).toString("base64")}`, decrypt: (kept) => Buffer.from(kept.replace("locked:", ""), "base64").toString() };
const card = { mates: 1, convexUrl: "https://convex.own.test/", signIn: "password" };
const PASSWORD = "a long enough password", WHO = { email: "owner@own.test", password: PASSWORD };
const answers = (body, status = 200) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
let dir, s, all, asked, cards, server;

/** What the server does with a code the browser brought (apps/web/src/app/api/session/mac/route.ts). */
function trade(init) {
  const { code, verifier, device } = JSON.parse(init.body), right = server.codes.get(code);
  server.codes.delete(code);
  if (!right || createHash("sha256").update(verifier).digest("base64url") !== right.challenge) return new Response(JSON.stringify({ error: "This sign-in is over. Try again." }), { status: 401 });
  const session = `session-${++server.made}`;
  server.device = device;
  server.sessions.add(session);
  server.people.set(session, right.person);
  return new Response(JSON.stringify({ session }));
}
/** The server's own sign-in (apps/web/src/app/api/session/route.ts). */
function door(init) {
  const said = (body, status = 200) => new Response(JSON.stringify(body), { status }), session = init.headers.authorization?.replace("Bearer ", "");
  server.asked.push([init.method, session ?? null]);
  if (server.away) throw new TypeError("fetch failed");
  if (init.method === "POST") {
    const { email, password, keep, device } = JSON.parse(init.body);
    if (email !== WHO.email || password !== PASSWORD) return said({ error: "That email and password do not match." }, 401);
    server.device = device;
    server.sessions.add(`session-${++server.made}`);
    return said(keep === "token" ? { session: `session-${server.made}` } : { ok: true });
  }
  if (init.method === "DELETE") { server.sessions.delete(session); return said({ ok: true }); }
  if (!server.sessions.has(session)) return said({ error: "signed_out" }, 401);
  return said({ token: `token-${++server.tokens}`, expiresAt: Date.now() + 3_600_000, user: { id: server.people.get(session) ?? "owner", firstName: "Noor", email: "owner@own.test" } });
}

function make(more = {}) {
  const fetch = async (url, init) => {
    if (String(url).endsWith("/.well-known/mates.json")) { asked.push([String(url), init]); return cards(); }
    if (String(url) === "https://mates.own.test/api/session") return door(init);
    if (String(url) === "https://mates.own.test/api/session/mac") return trade(init);
    return s.fetch(url, init);
  };
  const c = createCloud({ dir, secrets, clients: s.clients, fetch, settle: 10, openLink: (url) => s.opened.push(url), ...more });
  all.push(c);
  return c;
}
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-own-")); all = []; asked = []; cards = answers(card); s = standIn(); server = { codes: new Map(), people: new Map(), asked: [], sessions: new Set(), made: 0, tokens: 0, away: false }; });
afterEach(async () => { for (const c of all) await c.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function signIn(c) {
  const had = s.opened.length, done = c.signIn();
  await until(() => s.opened.length > had, "the browser");
  c.openUrl(s.back());
  await done;
  await inside(c);
}
const inside = (c) => until(() => c.state().link === "ready" && c.state().mates.length, "the mates");

test("an address is all it takes, however it is written", async () => {
  const own = { id: "own", own: true, name: "mates", appUrl: "https://mates.own.test", convexUrl: "https://convex.own.test" };
  for (const said of ["mates.own.test", " https://mates.own.test/ ", "HTTPS://Mates.Own.Test"]) expect(await findServer(said, answers(card))).toMatchObject(own);
  for (const [said, appUrl] of [["localhost:3000", "http://localhost:3000"], ["http://127.0.0.1:3000", "http://127.0.0.1:3000"]]) expect(await findServer(said, answers({ ...card, convexUrl: "http://convex.localhost:3210" }))).toMatchObject({ appUrl, name: new URL(appUrl).hostname });
  expect(await findServer(CLOUD.appUrl, () => { throw new Error("asked"); })).toBe(CLOUD);
});

test("an address that is none is refused before anything is asked", async () => {
  const never = () => { throw new Error("asked"); };
  for (const said of ["", "http://mates.own.test", "http://192.168.1.4:3000", "ftp://own.test"]) await expect(findServer(said, never)).rejects.toThrow(/^(That is not a web address|The address must start with https)/);
  for (const said of ["mates.own.test/settings", "https://a:b@own.test", "own.test?x=1"]) await expect(findServer(said, never)).rejects.toThrow("Write only the server's address");
});

test("a server that is too old, or something else, gets one short message", async () => {
  const no = "That is not a Mates server, or it is too old for this app.";
  for (const said of [answers("<html>", 200), answers("no", 404), answers("null"), answers({ ...card, mates: 2 }), answers({ ...card, convexUrl: "http://convex.own.test" }), answers({ ...card, signIn: undefined }), answers({ ...card, signIn: "clerk" }), answers("", 302)]) await expect(findServer("own.test", said)).rejects.toThrow(no);
  for (const said of [answers("", 502), async () => { throw new TypeError("fetch failed"); }]) await expect(findServer("own.test", said)).rejects.toThrow("The server did not answer");
});

test("what the web app answers is what the app reads, and nothing more", async () => {
  const was = process.env.NEXT_PUBLIC_CONVEX_URL;
  try {
    process.env.NEXT_PUBLIC_CONVEX_URL = "https://convex.own.test";
    const said = await (await GET()).json(); // Convex cannot be asked here, so no name
    expect(said).toEqual({ mates: 1, convexUrl: "https://convex.own.test", signIn: "password", browser: true, phone: true }); // what the app knows a Mates server by
    expect(await findServer("mates.own.test", GET)).toMatchObject({ convexUrl: "https://convex.own.test" });
    delete process.env.NEXT_PUBLIC_CONVEX_URL;
    expect((await GET()).status).toBe(503);
  } finally { if (was === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL; else process.env.NEXT_PUBLIC_CONVEX_URL = was; }
});

test("the address, the email and the password sign in, and it stays so after a restart; the password is kept nowhere", async () => {
  const c = make({ server: SERVER, deviceName: () => "Vera's Mac" });
  c.start();
  await c.useServer("mates.own.test", WHO);
  expect(server.device).toBe("Vera's Mac"); // by which this Mac alone can be signed out
  expect(asked.map(([url, init]) => [url, init.headers.authorization])).toEqual([["https://mates.own.test/.well-known/mates.json", undefined]]);
  await inside(c);
  expect(c.state()).toMatchObject({ server: { name: "Lee and Sons", url: "https://mates.own.test", own: true } });
  expect(c.whose()).toEqual({ server: "own https://convex.own.test", person: "owner" });
  expect(s.opened).toEqual([]); // no browser
  await c.close();
  const kept = secrets.decrypt(fs.readFileSync(path.join(dir, "session"), "utf8"));
  expect(kept).toContain("session-1");
  for (const file of fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile())) expect(fs.readFileSync(path.join(dir, file), "utf8")).not.toContain(PASSWORD);
  expect(kept).not.toContain(PASSWORD);
  const again = make({ server: undefined });
  again.start();
  expect(again.signedIn()).toBe(true);
  expect(again.serverName()).toBe("Lee and Sons"); // before it has answered
  await inside(again);
});

test("a wrong password, or a server that cannot be used, changes nothing", async () => {
  const c = make({ server: SERVER });
  c.start();
  await signIn(c);
  await expect(c.useServer("mates.own.test", { ...WHO, password: "nope" })).rejects.toThrow("That email and password do not match.");
  expect(await c.useServer("mates.own.test")).toBe("password"); // one that has no page to sign in on
  cards = answers("no", 404);
  await expect(c.useServer("own.test", WHO)).rejects.toThrow("not a Mates server");
  expect(c.signedIn()).toBe(true);
  expect(c.serverName()).toBe("Mates Cloud");
  expect(fs.existsSync(path.join(dir, "server.json"))).toBe(false);
});

test("changing the server signs out, and takes nothing along", async () => {
  const c = make({ server: SERVER });
  c.start();
  await signIn(c);
  const before = c.whose();
  await c.useServer("mates.own.test", WHO);
  await until(() => !s.alive, "Mates Cloud to be told");
  await inside(c);
  expect(c.whose().server).not.toBe(before.server); // so what is kept under the one's name is never the other's
  await c.useServer(null);
  expect(c.state()).toMatchObject({ link: "signed-out", account: null, mates: [], apps: null, projects: null, server: { name: "Mates Cloud", own: false } });
  expect(c.whose()).toBeNull();
  expect(keptServer(path.join(dir, "server.json"))).toBeNull();
  expect(fs.existsSync(path.join(dir, "session"))).toBe(false);
  await until(() => !server.sessions.size, "the server to be told");
});

test("signed out, the mates stay to be looked at, and the password brings the same person back", async () => {
  const c = make({ server: SERVER });
  c.start();
  await c.useServer("mates.own.test", WHO);
  await inside(c);
  await c.signOut();
  expect(c.state().link).toBe("ended");
  expect(c.state().mates.length).toBeGreaterThan(0);
  expect(server.sessions.size).toBe(0);
  await expect(c.signIn()).rejects.toThrow("Settings > Servers");
  await c.useServer("https://mates.own.test", WHO);
  expect(c.serverName()).toBe("Lee and Sons");
  await inside(c);
});

test("a server goes by its organization's name, as it is now, and by the last one when it is away", async () => {
  const c = make({ server: SERVER }), file = path.join(dir, "server.json"), kept = () => JSON.parse(fs.readFileSync(file, "utf8")).name;
  c.start();
  expect(c.naming("Sign in to Mates Cloud first.")).toBe("Sign in to Mates Cloud first.");
  await c.useServer("mates.own.test", WHO);
  await inside(c);
  expect([c.serverName(), kept()]).toEqual(["Lee and Sons", "Lee and Sons"]);
  // Renamed on the web, or by this app through the same update.
  s.db["core/organizations/utils:getSelectedAccount"] = ({ accountId }) => (accountId === "org1" ? { _id: "org1", name: "Vera's $& mates" } : null);
  s.set("core/organizations/index:listForUser", [{ _id: "org1", name: "Vera's $& mates" }]);
  await until(() => c.serverName() === "Vera's $& mates", "the new name");
  expect(c.state()).toMatchObject({ server: { name: "Vera's $& mates" }, account: { workspace: "Vera's $& mates" } });
  expect(kept()).toBe("Vera's $& mates");
  expect(c.naming("Sign in to Mates Cloud first. Casuro is busy.")).toBe("Sign in to Vera's $& mates first. Vera's $& mates is busy.");
  await c.useServer(null);
  expect([c.serverName(), fs.existsSync(file)]).toEqual(["Mates Cloud", false]);
  // One kept by a version that named it by its address.
  fs.writeFileSync(file, JSON.stringify({ appUrl: "https://mates.own.test", convexUrl: "https://convex.own.test", name: "mates.own.test" }));
  expect(keptServer(file).name).toBe("mates");
});

test("only the server's own word ends a sign-in", async () => {
  const { createPasswordSession, openSession } = await import("../apps/desktop/electron/cloud/password-session.cjs");
  const at = await findServer("mates.own.test", answers(card)), fetch = async (_, init) => door(init), changed = [];
  const own = createPasswordSession({ server: at, file: path.join(dir, "session"), secrets, fetch, log() {}, opened: await openSession(at, WHO, "Vera's Mac", fetch), on: { changed: () => changed.push(1) } });
  expect(await own.token()).toBe("session-1"); // for the web app
  const first = await own.token("convex");
  expect(await own.token("convex")).toBe(first);
  expect(await own.token("convex", true)).not.toBe(first);
  server.away = true;
  await expect(own.token("convex", true)).rejects.toThrow();
  expect(own.signedIn()).toBe(true);
  server.away = false;
  server.sessions.clear(); // another password on the server
  expect(await own.token("convex", true)).toBeNull();
  expect([own.signedIn(), own.user(), changed.length, fs.existsSync(path.join(dir, "session"))]).toEqual([false, null, 1, false]);
});

test("what is kept of a server is checked again, and Casuro's data keeps its name", () => {
  const file = path.join(dir, "server.json");
  for (const bad of ["{", "{}", JSON.stringify({ appUrl: "http://own.test", convexUrl: "https://x.test" })]) { fs.writeFileSync(file, bad); expect(keptServer(file)).toBeNull(); }
  expect(keyOf(CLOUD)).toBe(CLOUD.clerkKey);
});

const BROWSER = { ...card, browser: true, name: "Corner Bakery" };
/** The person lets the app in, in their browser, as `person`. Answers what the browser is shown next. */
async function letIn(person, more = {}) {
  const page = new URL(s.opened.at(-1)), code = `code-${Math.random()}`, asked = page.searchParams;
  expect(page.origin + page.pathname).toBe("https://mates.own.test/sign-in/mac");
  server.codes.set(code, { person, challenge: asked.get("challenge"), ...more });
  const res = await fetch(`http://127.0.0.1:${asked.get("port")}/?${new URLSearchParams({ code, state: asked.get("state") })}`, { redirect: "manual" });
  return res.headers.get("location");
}
/** Starts something that opens the browser, without waiting for its end. */
async function inBrowser(doing) { const had = s.opened.length, done = doing(); done.catch(() => {}); await until(() => s.opened.length > had, "the browser"); return { done }; }

test("a newer server is signed in to in the browser, and again after a restart", async () => {
  cards = answers(BROWSER);
  let front = 0;
  const c = make({ server: SERVER, deviceName: () => "Vera's Mac", front: () => front++ });
  c.start();
  const { done } = await inBrowser(() => c.useServer("mates.own.test"));
  expect(c.state().link).toBe("signing-in");
  expect(await letIn("vera")).toBe("https://mates.own.test/sign-in/mac?end=in");
  await done;
  await inside(c);
  expect([server.device, front]).toEqual(["Vera's Mac", 1]);
  expect(c.whose()).toEqual({ server: "own https://convex.own.test", person: "vera" });
  expect(c.state().server).toMatchObject({ own: true, browser: true });
  await c.signOut();
  expect(c.state().link).toBe("ended");
  const again = await inBrowser(() => c.signIn());
  await letIn("vera");
  await again.done;
  await inside(c);
  await c.close();
  const next = make({ server: undefined });
  next.start();
  expect([next.signedIn(), next.state().server.browser]).toEqual([true, true]);
});

test("a code that is not this sign-in's changes nothing, and one the server refuses ends it", async () => {
  cards = answers(BROWSER);
  const c = make({ server: SERVER });
  c.start();
  await signIn(c);
  const { done } = await inBrowser(() => c.useServer("mates.own.test"));
  const asked = new URL(s.opened.at(-1)).searchParams, at = `http://127.0.0.1:${asked.get("port")}`;
  for (const path of ["/", "/?code=x&state=nope", `/?state=${asked.get("state")}`, `/other?code=x&state=${asked.get("state")}`]) expect((await fetch(at + path, { redirect: "manual" })).status).toBe(404);
  expect(c.state().link).toBe("ready"); // still on the one before
  expect(await letIn("vera", { challenge: "another app's" })).toBe("https://mates.own.test/sign-in/mac?end=out");
  await expect(done).rejects.toThrow("This sign-in is over");
  expect([c.serverName(), c.signedIn(), server.sessions.size]).toEqual(["Mates Cloud", true, 0]);
  await expect(fetch(at)).rejects.toThrow(); // nothing listens any more
});

test("a sign-in that is given up, or begun anew, leaves everything as it was", async () => {
  cards = answers(BROWSER);
  const c = make({ server: SERVER });
  c.start();
  await signIn(c);
  const one = await inBrowser(() => c.useServer("mates.own.test")), two = await inBrowser(() => c.useServer("mates.own.test"));
  await one.done;
  await c.signOut("signing-in");
  await two.done;
  expect([c.serverName(), c.signedIn(), c.state().link]).toEqual(["Mates Cloud", true, "ready"]);
});

test("another person on the same server sees nothing of the one before", async () => {
  cards = answers(BROWSER);
  const c = make({ server: SERVER, saveAfter: 10 });
  c.start();
  const as = async (person) => { const { done } = await inBrowser(() => c.useServer("mates.own.test")); await letIn(person); await done; };
  await as("vera");
  await inside(c);
  await c.chat(c.state().mates[0].id);
  await until(() => fs.existsSync(path.join(dir, "last.json")), "it to be kept");
  const before = c.whose();
  await as("lee");
  expect(c.whose()).toEqual({ ...before, person: "lee" });
  expect(fs.existsSync(path.join(dir, "chats"))).toBe(false);
  expect(fs.existsSync(path.join(dir, "last.json"))).toBe(false);
});

test("what was last seen on another server is not shown for a person of the same id", async () => {
  fs.writeFileSync(path.join(dir, "last.json"), JSON.stringify({ server: "own https://other.test", person: { id: "owner" }, mates: [{ id: "m", name: "Theirs" }] }));
  const c = make({ server: await findServer("mates.own.test", answers(BROWSER)) });
  c.start();
  expect([c.state().mates, c.whose()]).toEqual([[], null]);
});

test("somebody removed on the server is signed out here at once, not when their token runs out", async () => {
  const c = make({ server: SERVER });
  c.start();
  await c.useServer("mates.own.test", WHO);
  await inside(c);
  const tell = () => { for (const sub of s.convex.subs) if (sub.name === "team/server:here") sub.send(); };
  s.db["team/server:here"] = false;
  tell(); // the server knows better: the session is still good
  await until(() => server.asked.filter(([how]) => how === "GET").length > 1, "the server to be asked");
  expect(c.signedIn()).toBe(true);
  server.sessions.clear();
  tell();
  await until(() => !c.signedIn(), "the end of the sign-in");
  expect(fs.existsSync(path.join(dir, "session"))).toBe(false);
});
