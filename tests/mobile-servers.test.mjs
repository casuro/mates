import { expect, test } from "bun:test";
import { findServer, originOf } from "../apps/mobile/src/lib/servers.ts";
import { codeFrom, createServerSession, openWithCode, openWithPassword, signInPage } from "../apps/mobile/src/lib/server-session.ts";

// The iPhone app on a server somebody hosts themselves: found by its address, signed in to, and signed out of only when the server says so.
// The Mac app's are in desktop-own-server.test.mjs.

const card = { mates: 1, convexUrl: "https://convex.own.test/", signIn: "password", phone: true, name: "  Acme  Inc " };
const json = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const find = (text, answer, more) => findServer(text, { fetch: answer, ...more });
const NOT_ONE = /not a Mates server/, FAR = /did not answer/;

test("an address is https, whole, and nothing more", () => {
  for (const [said, origin] of [["mates.acme.test", "https://mates.acme.test"], [" https://Mates.Acme.test/ ", "https://mates.acme.test"], ["acme.test:8443", "https://acme.test:8443"]]) expect(originOf(said)).toBe(origin);
  expect(() => originOf("http://acme.test")).toThrow("The address must start with https://.");
  expect(() => originOf("http://localhost:3000")).toThrow("https://");
  expect(originOf("localhost:3000", true)).toBe("http://localhost:3000");
  expect(() => originOf("http://acme.test", true)).toThrow("https://");
  for (const said of ["https://acme.test/login", "https://me:word@acme.test", "acme.test?x=1"]) expect(() => originOf(said)).toThrow("Write only the server's address");
  for (const said of ["", "   ", "not a server"]) expect(() => originOf(said)).toThrow("not a web address");
});

test("a server says what it is, and is told nothing", async () => {
  let asked;
  const server = await find("mates.own.test", async (url, init) => { asked = [url, init]; return json(card); });
  expect(server).toEqual({ kind: "server", key: "own https://convex.own.test", name: "Acme Inc", appUrl: "https://mates.own.test", convexUrl: "https://convex.own.test", browser: true });
  expect(asked[0]).toBe("https://mates.own.test/.well-known/mates.json");
  expect([asked[1].redirect, asked[1].credentials, Object.keys(asked[1].headers)]).toEqual(["manual", "omit", ["accept"]]);
});

test("one that cannot send a phone back takes a password, even when it can sign a Mac in", async () => {
  const { phone: _, name: __, ...older } = card;
  expect(await find("mates.own.test", async () => json({ ...older, browser: true }))).toMatchObject({ browser: false, name: "mates" });
});

test("anything else is no server, and one out of reach is said to be", async () => {
  for (const answer of [json("<html>"), json({}), json({ ...card, mates: 2 }), json({ ...card, convexUrl: "http://convex.own.test" }), json("", 404), new Response(null, { status: 302, headers: { location: "https://elsewhere.test" } }), json(JSON.stringify({ ...card, pad: "x".repeat(30_000) }))]) {
    await expect(find("own.test", async () => answer)).rejects.toThrow(NOT_ONE);
  }
  await expect(find("own.test", async () => json("", 502))).rejects.toThrow(FAR);
  await expect(find("own.test", async () => { throw new TypeError("no"); })).rejects.toThrow(FAR);
  await expect(find("own.test", (_, { signal }) => new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason))), { wait: 5 })).rejects.toThrow(FAR);
  await expect(find("app.cloud.test", async () => json(card), { cloudUrl: "https://app.cloud.test" })).rejects.toThrow("Mates Cloud");
});

test("a very long answer is not read to its end", async () => {
  let pulled = 0;
  const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(10_000).fill(120)); } });
  await expect(find("own.test", async () => new Response(endless))).rejects.toThrow(NOT_ONE);
  expect(pulled).toBeLessThan(6);
});

const own = { kind: "server", key: "own https://convex.own.test", name: "Acme", appUrl: "https://mates.own.test", convexUrl: "https://convex.own.test", browser: true };

/** A server's /api/session, and a phone to sign in with. */
function world() {
  const w = { sessions: new Set(["s1"]), firstName: "Noor", tokens: 0, asked: [], kept: null, now: 0, answer: null, changes: 0 };
  w.fetch = async (url, init) => {
    const session = init.headers.authorization?.replace("Bearer ", "") ?? null;
    w.asked.push([init.method, new URL(url).pathname, session]);
    w.init = init;
    if (w.answer) return w.answer(init);
    if (init.method === "POST") {
      w.body = JSON.parse(init.body);
      if (w.body.password === "wrong") return json({ error: "That email and password do not match." }, 401);
      w.sessions.add("s2");
      return json({ session: "s2" });
    }
    if (init.method === "DELETE") { w.sessions.delete(session); return json({ ok: true }); }
    if (!w.sessions.has(session)) return json({ error: "signed_out" }, 401);
    return json({ token: `t${++w.tokens}`, expiresAt: w.now + 3_600_000, user: { id: "owner", firstName: w.firstName, email: "noor@own.test" } });
  };
  w.storage = { read: () => w.kept, write: async (text) => { w.kept = text; } };
  w.start = (more) => createServerSession({ server: own, storage: w.storage, fetch: w.fetch, now: () => w.now, changed: () => { w.changes++; }, pause: async () => {}, ...more });
  return w;
}
const user = { id: "owner", firstName: "Noor", lastName: null, email: "noor@own.test" };

test("an email and its password open a session, which is kept, and the password is not", async () => {
  const w = world();
  const opened = await openWithPassword(w.fetch, own, { email: " noor@own.test ", password: "a long password" }, "Noor's iPhone");
  expect(w.body).toEqual({ email: "noor@own.test", password: "a long password", keep: "token", device: "Noor's iPhone" });
  expect([w.init.redirect, w.init.credentials]).toEqual(["error", "omit"]);
  const s = w.start({ opened });
  await s.stored();
  expect(s.user()).toEqual(user);
  expect(s.session()).toBe("s2");
  expect(await s.token()).toBe("t1"); // the one the sign-in brought
  expect(JSON.parse(w.kept)).toEqual({ server: own.key, session: "s2", user });
  expect(w.start().user()).toEqual(user); // the next launch
  expect(createServerSession({ server: { ...own, key: "own https://other.test" }, storage: w.storage, fetch: w.fetch }).user()).toBeNull();
  await expect(openWithPassword(w.fetch, own, { email: "a", password: "wrong" }, "x")).rejects.toThrow("do not match");
});

test("the page's code is traded with the phone's own word, and one for another sign-in is not taken", async () => {
  const w = world();
  expect(signInPage(own, "c".repeat(43), "s".repeat(64))).toBe(`https://mates.own.test/sign-in/mac?app=iphone&challenge=${"c".repeat(43)}&state=${"s".repeat(64)}`);
  expect(codeFrom("mates://signed-in?code=abc&state=mine", "mine")).toBe("abc");
  expect(codeFrom("mates://signed-in?code=abc&state=other", "mine")).toBeNull();
  expect(codeFrom("mates://elsewhere?code=abc&state=mine", "mine")).toBeNull();
  expect(codeFrom("mates://signed-in?state=mine", "mine")).toBeNull();
  expect((await openWithCode(w.fetch, own, "abc", "word", "iPhone")).session).toBe("s2");
  expect(w.body).toEqual({ code: "abc", verifier: "word", device: "iPhone" });
  expect(w.asked[0].slice(0, 2)).toEqual(["POST", "/api/session/mac"]);
});

test("a session that cannot be used is ended", async () => {
  const w = world();
  const real = w.fetch;
  const fetch = (url, init) => (init.method === "GET" ? json("", 503) : real(url, init));
  await expect(openWithCode(fetch, own, "abc", "word", "iPhone")).rejects.toThrow(FAR);
  expect(w.sessions.has("s2")).toBe(false);
});

const signedIn = () => { const w = world(); w.kept = JSON.stringify({ server: own.key, session: "s1", user }); return w; };

test("a token is used while it is good, asked for once however many want it, and anew when refused", async () => {
  const w = signedIn(), s = w.start();
  expect(await Promise.all([s.token(), s.token(), s.token()])).toEqual(["t1", "t1", "t1"]);
  w.now = 3_600_000 - 61_000;
  expect(await s.token()).toBe("t1");
  w.now += 2_000;
  expect(await s.token()).toBe("t2");
  expect(await s.token(true)).toBe("t3");
});

test("only the server's own word signs the phone out", async () => {
  const w = signedIn(), s = w.start();
  let tries = 0;
  w.answer = () => { if (++tries === 4) w.answer = null; if (tries === 1) throw new TypeError("offline"); return tries === 2 ? json("", 503) : json({ error: "proxy" }, 401); };
  expect(await s.token()).toBe("t1");
  expect(s.session()).toBe("s1");
  w.sessions.clear();
  await s.check();
  expect([s.user(), s.session(), w.kept, w.changes]).toEqual([null, null, null, 1]);
  expect(await s.token()).toBeNull();
});

test("a new name on the server is taken over", async () => {
  const w = signedIn(), s = w.start();
  w.firstName = "Nora";
  await s.token();
  expect([s.user().firstName, JSON.parse(w.kept).user.firstName, w.changes]).toEqual(["Nora", "Nora", 1]);
});

test("signing out forgets at once and tells the server, reached or not", async () => {
  const w = signedIn(), s = w.start();
  const out = s.signOut();
  expect([s.user(), w.kept]).toEqual([null, null]);
  await out;
  expect(w.asked).toEqual([["DELETE", "/api/session", "s1"]]);
  const away = signedIn(), t = away.start();
  away.answer = () => { throw new TypeError("offline"); };
  await t.signOut();
  expect(away.kept).toBeNull();
});

test("a phone that leaves while the server is out of reach stops asking", async () => {
  const w = signedIn();
  w.answer = () => { throw new TypeError("offline"); };
  let s;
  s = w.start({ pause: async () => { void s.signOut(); } });
  expect(await s.token()).toBeNull();
});
