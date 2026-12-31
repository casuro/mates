import { afterAll, beforeAll, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { SignJWT, exportJWK, generateKeyPair } from "../apps/web/node_modules/jose/dist/webapi/index.js";
import { backend } from "./events-reads-db.mjs";

// Signing in with the team's own provider, from the button to the session:
// the web app's routes and convex/team/provider.ts against a small provider
// on this machine, which checks what a real one checks.

const SECRET = "server-secret";
const BASE = "https://mates.example.com";
const ENV = { FLUE_AGENT_SECRET: SECRET, NEXT_PUBLIC_BASE_APP_URL: BASE, AI_KEY_ENC_SECRET: "a key of the tests", SERVER_TOKEN_KEY: "links are signed with this" };
const before = Object.keys(ENV).map((name) => process.env[name]);

let world, identity;
const TASKS = "../apps/web/src/lib/mcp/tasks.ts"; // by its file: a stand-in for "@/..." could not be put back
const realTasks = { ...(await import(TASKS)) };
mock.module(TASKS, () => ({ ...realTasks, secret: () => SECRET, convex: () => ({ setAuth: () => {}, action: (fn, args) => world.action.runAction(fn, args) }) }));
mock.module("@clerk/nextjs/server", () => ({
  currentUser: async () => null,
  auth: async () => ({ userId: identity.subject, sessionId: null, getToken: async () => identity.subject }),
  clerkClient: async () => ({ users: {} }),
}));

const { NextRequest } = await import("../apps/web/node_modules/next/server.js");
const provider = await import("../apps/web/convex/team/provider.ts");
const { addPerson, hashOf } = await import("../apps/web/convex/lib/signInAccounts.ts");
const { linkToken } = await import("../apps/web/convex/lib/signInLinks.ts");
const { issuerOf, domainOf } = await import("../apps/web/convex/lib/providerAddress.ts");
const { refusedMessage } = await import("../apps/web/src/lib/owner-sign-in/refusals.ts");
const { whoCameBack } = await import("../apps/web/src/lib/owner-sign-in/provider.ts");
const routes = {
  provider: await import("../apps/web/src/app/api/session/provider/route.ts"),
  test: await import("../apps/web/src/app/api/session/test/route.ts"),
  return: await import("../apps/web/src/app/api/session/return/route.ts"),
};

// ---- a provider ----

const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
const stranger = await generateKeyPair("RS256");
/** Who is at the provider's page, and how it misbehaves. */
let at, bad, asked;
const codes = new Map();
const idp = createServer(async (req, res) => {
  const url = new URL(req.url, issuer);
  const json = (body, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (url.pathname === "/.well-known/openid-configuration") {
    return json({
      issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/me`, jwks_uri: `${issuer}/keys`,
      response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"],
      ...(bad.post ? { token_endpoint_auth_methods_supported: ["client_secret_post"] } : {}),
    });
  }
  if (url.pathname === "/keys") return json({ keys: [{ ...(await exportJWK(publicKey)), kid: "one", alg: "RS256", use: "sig" }] });
  if (url.pathname === "/me") return json({ sub: at.sub, ...at.asked });
  if (url.pathname === "/token") {
    let text = "";
    for await (const chunk of req) text += chunk;
    const form = new URLSearchParams(text);
    const basic = Buffer.from((req.headers.authorization ?? "").slice(6), "base64").toString().split(":").map(decodeURIComponent);
    const [id, secret] = bad.post ? [form.get("client_id"), form.get("client_secret")] : basic;
    if (id !== "mates" || secret !== "s3cret/&:") return json({ error: "invalid_client" }, 401);
    const code = codes.get(form.get("code"));
    codes.delete(form.get("code"));
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (!code || code.challenge !== challenge || form.get("redirect_uri") !== code.redirect) return json({ error: "invalid_grant" }, 400);
    const token = await new SignJWT({ nonce: bad.nonce ?? code.nonce, ...at.claims })
      .setProtectedHeader({ alg: "RS256", kid: "one" }).setIssuer(bad.issuer ?? issuer).setAudience(bad.audience ?? "mates").setSubject(at.sub).setIssuedAt().setExpirationTime("5m")
      .sign(bad.key ? stranger.privateKey : privateKey);
    return json({ access_token: "access", token_type: "Bearer", id_token: token });
  }
  json({}, 404);
});
await new Promise((resolve) => idp.listen(0, "127.0.0.1", resolve));
const issuer = `http://127.0.0.1:${idp.address().port}`;

beforeAll(() => void Object.assign(process.env, ENV));
afterAll(() => {
  idp.close();
  mock.module(TASKS, () => realTasks);
  setSystemTime();
  Object.keys(ENV).forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
});

// ---- a browser ----

const DRAFT = { kind: "oidc", name: "Acme", where: issuer, clientId: "mates", secret: "s3cret/&:" };
let jar;
const cookies = () => ({ cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") });
const keep = (response) => {
  for (const { name, value, maxAge } of response.cookies.getAll()) if (maxAge === 0) jar.delete(name); else jar.set(name, value);
  return response;
};
/** The web app at an address of its own, as it sees itself behind a proxy. */
const visit = async (route, query = "") => keep(await routes[route].GET(new NextRequest(`http://web:3000/api/session/${route}${query}`, { headers: cookies() })));
/** At the provider's page: signs in as `at`, and gives the address it sends the browser back to. */
const signInThere = (page) => {
  const url = new URL(page);
  asked = Object.fromEntries(url.searchParams);
  expect(url.origin + url.pathname).toBe(`${issuer}/authorize`);
  expect(asked).toMatchObject({ client_id: "mates", response_type: "code", redirect_uri: `${BASE}/api/session/return`, code_challenge_method: "S256" });
  const code = `code-${codes.size}-${Math.random()}`;
  codes.set(code, { challenge: asked.code_challenge, nonce: asked.nonce, redirect: asked.redirect_uri });
  return `?${new URLSearchParams({ code, state: asked.state })}`;
};
const signIn = async (query = "") => visit("return", signInThere((await visit("provider", query)).headers.get("location")));
const place = (response) => response.headers.get("location").replace(BASE, "");
const refused = (code, rest = "") => `/sign-in?refused=${code}${rest}`;

const startTest = async (draft = DRAFT) => {
  const response = keep(await routes.test.POST(new NextRequest("http://web:3000/api/session/test", { method: "POST", headers: { ...cookies(), "content-type": "application/json" }, body: JSON.stringify({ draft }) })));
  return { status: response.status, ...(await response.json()) };
};
const ctx = () => world.execution();
const save = (args) => provider.save._handler(ctx(), args);
const result = (id) => provider.testResult._handler(ctx(), { id });
const passTest = async (draft) => {
  const { id, url } = await startTest(draft);
  await visit("return", signInThere(url));
  return id;
};
const settings = () => world.tables.serverSettings[0];
const accounts = () => world.tables.signInAccounts;
const invite = async (email, role = "member") => {
  const row = world.add("signInLinks", { purpose: "invite", email, role, madeBy: accounts()[0].userId, expiresAt: Date.now() + 60_000 });
  return { row, token: await linkToken(row._id) };
};
const person = (sub, email, claims = {}) => ({ sub, claims: { email, email_verified: true, name: "Priya de Boer", ...claims } });

beforeEach(async () => {
  setSystemTime();
  identity = { subject: "owner" };
  world = backend({}, { identity });
  jar = new Map();
  bad = {};
  at = person("nora", "nora@acme.com");
  const organization = world.add("organizations", { name: "Acme", memberCount: 0 });
  world.add("serverSettings", { organizationId: organization._id, way: "password" });
  await addPerson(ctx(), { subject: "owner", email: "nora@acme.com", firstName: "Nora", role: "admin", passwordHash: "kept" });
});
/** With the provider switched on, and nobody signed in. */
const on = async (domain) => {
  await save({ way: "provider", testId: await passTest(), domain });
  jar.clear();
  identity.subject = "nobody";
};

test("a test really signs in, stores nothing but that it passed, and only then can be saved", async () => {
  const { id, url } = await startTest();
  expect(await result(id)).toEqual({ state: "testing" });
  await expect(save({ way: "provider", testId: id })).rejects.toThrow("Test it first.");
  await expect(save({ way: "provider" })).rejects.toThrow("Test it first.");
  const over = await visit("return", signInThere(url));
  expect(asked.prompt).toBe("select_account");
  expect(await over.text()).toContain("You can close this window.");
  expect(await result(id)).toEqual({ state: "passed", as: "nora@acme.com" });
  expect(jar.size).toBe(0); // nobody is signed in by it
  expect(world.tables.ownerSessions).toBeUndefined();
  expect(accounts()[0].providerSubject).toBeUndefined();

  await save({ way: "provider", testId: id, domain: " @Acme.com " });
  expect(settings()).toMatchObject({ way: "provider", domain: "acme.com", provider: { kind: "oidc", name: "Acme", issuer, clientId: "mates" } });
  expect(await provider.current._handler(ctx(), {})).toEqual({ way: "provider", draft: { kind: "oidc", name: "Acme", where: issuer, clientId: "mates" }, secretSaved: true, domain: "acme.com" });
  expect(JSON.stringify(world.tables)).not.toContain(DRAFT.secret);
  await save({ way: "password" });
  await save({ way: "provider" }); // the one from before
  expect(settings().provider.issuer).toBe(issuer);
});

test("a saved secret is used again only with the client and the address it was typed for", async () => {
  await save({ way: "provider", testId: await passTest() });
  expect(await result(await passTest({ ...DRAFT, secret: "", name: "Acme ID" }))).toMatchObject({ state: "passed" });
  for (const other of [{ clientId: "another" }, { where: "https://evil.example.com" }, { kind: "okta" }]) expect(await startTest({ ...DRAFT, secret: "", ...other })).toEqual({ status: 400, error: "Enter the client secret." });
});

test("a test that fails says why, and only to the admin who started it", async () => {
  const wrong = await passTest({ ...DRAFT, secret: "nope" });
  expect(await result(wrong)).toEqual({ state: "failed", why: "The client ID and secret do not match." });
  await expect(save({ way: "provider", testId: wrong })).rejects.toThrow("Test it first.");
  const { id, url } = await startTest();
  await visit("return", `?error=access_denied&state=${new URL(url).searchParams.get("state")}`);
  expect(await result(id)).toEqual({ state: "failed", why: "The sign-in was stopped before it was done." });
  expect(await startTest({ ...DRAFT, where: "http://acme.example.com" })).toEqual({ status: 400, error: "Enter an address that begins with https://." });
  expect(await startTest({ ...DRAFT, where: `${issuer}/nothing` })).toEqual({ status: 400, error: "No sign-in provider was found at that address." });

  const passed = await passTest();
  await addPerson(ctx(), { subject: "zoe", email: "zoe@acme.com", firstName: "Zoe", role: "admin" });
  await addPerson(ctx(), { subject: "sam", email: "sam@acme.com", firstName: "Sam", role: "member" });
  identity.subject = "zoe";
  expect(await result(passed)).toMatchObject({ state: "failed" });
  await expect(save({ way: "provider", testId: passed })).rejects.toThrow("Test it first.");
  identity.subject = "sam";
  await expect(save({ way: "password" })).rejects.toThrow("Only an admin");
  await expect(provider.current._handler(ctx(), {})).rejects.toThrow("Only an admin");
  expect(await startTest()).toEqual({ status: 400, error: "Only an admin can do that." });
});

test("somebody here signs in by their verified email, and is known by the provider's own name for them from then on", async () => {
  await on();
  const response = await signIn("?return_to=/chats/one");
  expect(place(response)).toBe("/chats/one");
  expect(await hashOf(jar.get("mates_session"))).toBe(world.tables.ownerSessions[0].sessionHash);
  expect(jar.size).toBe(1);
  expect(accounts()[0]).toMatchObject({ issuer, providerSubject: "nora", passwordHash: "kept" });

  at = person("nora", "new-name@elsewhere.com");
  expect(place(await signIn())).toBe("/");
  at = person("another-nora", "nora@acme.com"); // the email given to somebody else since
  expect(place(await signIn())).toBe(refused("taken"));
  expect(accounts()).toHaveLength(1);
});

test("an app's sign-in page keeps its whole query through the provider, also when the first try is refused", async () => {
  await on();
  const page = `/sign-in/mac?app=iphone&challenge=${"c".repeat(43)}&state=${"s-_".repeat(8)}`;
  expect(place(await signIn(`?return_to=${encodeURIComponent(page)}`))).toBe(page);
  at = person("eve", "eve@acme.com");
  const back = place(await signIn(`?return_to=${encodeURIComponent(page)}`));
  expect(new URL(back, BASE).searchParams.get("return_to")).toBe(page);
});

test("an invited email comes in when the provider vouches for it, and nobody else does", async () => {
  await on();
  await invite("priya@acme.com", "admin");
  at = person("priya", "Priya@acme.com", { email_verified: false });
  expect(place(await signIn("?return_to=/chats/one"))).toBe(refused("unverified", "&return_to=%2Fchats%2Fone"));
  at = person("eve", "eve@acme.com");
  expect(place(await signIn())).toBe(refused("unknown"));
  expect(jar.size).toBe(0);
  expect(world.tables.users).toHaveLength(1);

  at = person("priya", "Priya@acme.com");
  expect(place(await signIn())).toBe("/");
  expect(world.tables.signInLinks).toEqual([]);
  expect(accounts()[1]).toMatchObject({ email: "priya@acme.com", issuer, providerSubject: "priya" });
  expect(world.tables.users[1]).toMatchObject({ firstName: "Priya", lastName: "de Boer" });
  expect(world.tables.memberships[1]).toMatchObject({ role: "admin", status: "active" });
});

test("an email the provider gives only when asked counts too", async () => {
  await on();
  at = { sub: "nora", claims: {}, asked: { email: "nora@acme.com", email_verified: true } };
  expect(place(await signIn())).toBe("/");
});

test("an invitation's link lets in whoever holds it, whatever their email, once", async () => {
  await on();
  const { token } = await invite("priya@acme.com");
  at = person("priya", "priya@home.example", { email_verified: false });
  expect(place(await signIn(`?join=${token}`))).toBe("/join"); // where the iPhone app is offered
  expect(accounts()[1]).toMatchObject({ email: "priya@acme.com", providerSubject: "priya" });
  expect(place(await visit("provider", `?join=${token}`))).toBe(refused("invitation"));
  expect(place(await visit("provider", "?join=made-up"))).toBe(refused("invitation"));

  // Two at the provider's page with one link: the first has it.
  const again = await invite("sam@acme.com");
  const [one, two] = [await visit("provider", `?join=${again.token}`), await visit("provider", `?join=${again.token}`)].map((r) => r.headers.get("location"));
  at = person("sam", undefined);
  expect(place(await visit("return", signInThere(one)))).toBe("/join");
  at = person("eve", undefined);
  expect(place(await visit("return", signInThere(two)))).toBe(refused("invitation"));
});

test("everyone at the domain comes in, but not somebody who was removed, until they are invited", async () => {
  await on("acme.com");
  at = person("priya", "priya@acme.com");
  expect(place(await signIn())).toBe("/");
  expect(world.tables.memberships[1].role).toBe("member");
  for (const email of ["eve@notacme.com", "eve@sub.acme.com", "eve@acme.com.evil.com"]) {
    at = person("eve", email);
    expect(place(await signIn())).toBe(refused("unknown"));
  }

  // As team/people.ts removes somebody.
  await ctx().db.delete(accounts()[1]._id);
  world.tables.memberships[1].status = "disabled";
  at = person("priya", "priya@acme.com");
  expect(place(await signIn())).toBe(refused("unknown"));
  await invite("priya@acme.com");
  expect(place(await signIn())).toBe("/");
  expect(world.tables.users).toHaveLength(2);
});

test("a seat that is not active opens nothing", async () => {
  await on("acme.com");
  await signIn();
  world.tables.memberships[0].status = "disabled";
  jar.clear();
  expect(place(await signIn())).toBe(refused("unknown"));
  expect(jar.size).toBe(0);
});

test("a way back counts once, in the browser it began in, and for ten minutes", async () => {
  await on();
  const begin = async () => signInThere((await visit("provider")).headers.get("location"));
  let way = await begin();
  const mine = new Map(jar);
  jar.clear();
  expect(place(await visit("return", way))).toBe(refused("late")); // another browser
  jar = new Map(mine);
  expect(place(await visit("return", way))).toBe("/");
  jar = new Map(mine);
  expect(place(await visit("return", way))).toBe(refused("late")); // again
  way = await begin();
  setSystemTime(Date.now() + provider.FLOW_MS + 1000);
  expect(place(await visit("return", way))).toBe(refused("late"));
  setSystemTime();
  expect(place(await visit("return", "?code=x&state=made-up"))).toBe(refused("late"));
  expect(place(await visit("return"))).toBe(refused("late"));
});

test("an answer that is not the provider's own, or is for another sign-in, opens nothing", async () => {
  const error = console.error;
  console.error = () => {};
  try {
    await on();
    for (const wrong of [{ nonce: "another" }, { issuer: "https://evil.example.com" }, { audience: "another-app" }, { key: true }]) {
      bad = wrong;
      expect(place(await signIn())).toBe(refused("failed"));
    }
    bad = {};
    expect(place(await visit("return", signInThere((await visit("provider")).headers.get("location").replace(/code_challenge=[^&]+/, "code_challenge=another"))))).toBe(refused("failed"));
    expect(jar.size).toBe(0);
    expect(world.tables.ownerSessions).toBeUndefined();
  } finally {
    console.error = error;
  }
});

test("a provider that wants the secret in the form gets it there", async () => {
  bad = { post: true };
  await on();
  expect(place(await signIn())).toBe("/");
});

test("nobody goes to a provider that is switched off, or comes back from it", async () => {
  expect(place(await visit("provider"))).toBe(refused("off"));
  await on();
  const way = signInThere((await visit("provider")).headers.get("location"));
  settings().way = "password";
  expect(place(await visit("return", way))).toBe(refused("off"));
});

test("nobody is sent on to another site", async () => {
  await on();
  for (const other of ["https://evil.com", "//evil.com", "/%09/evil.com"]) expect(place(await signIn(`?return_to=${other}`))).toMatch(/^\/(?!\/)/);
});

test("Microsoft's email counts only with its own word for the domain, and its people by oid", async () => {
  const who = async (claims) => {
    at = { sub: "pairwise", claims };
    const { providerPage, newFlow } = await import("../apps/web/src/lib/owner-sign-in/provider.ts");
    const flow = newFlow();
    const page = await providerPage({ issuer, clientId: "mates" }, flow);
    return await whoCameBack({ kind: "microsoft", issuer, clientId: "mates", secret: DRAFT.secret }, flow, new URLSearchParams(signInThere(page)));
  };
  expect(await who({ email: "nora@acme.com", email_verified: true, oid: "nora-oid" })).toEqual({ issuer, subject: "nora-oid", email: undefined, name: undefined });
  expect(await who({ email: "nora@acme.com", xms_edov: true, oid: "nora-oid", name: "Nora" })).toEqual({ issuer, subject: "nora-oid", email: "nora@acme.com", name: "Nora" });
});

test("only the web app may ask", async () => {
  for (const name of ["start", "startTest", "take", "finish", "finishTest"]) await expect(provider[name]._handler(world.action, { secret: "another" })).rejects.toThrow("Invalid server secret");
});

test("what an admin types becomes an address", () => {
  const tenant = "0F8fad5b-d9cb-469f-a165-70867728950e";
  expect(issuerOf("google", "")).toEqual({ issuer: "https://accounts.google.com" });
  expect(issuerOf("microsoft", ` ${tenant} `)).toEqual({ issuer: `https://login.microsoftonline.com/${tenant.toLowerCase()}/v2.0` });
  expect(issuerOf("microsoft", "common")).toHaveProperty("why"); // everybody at Microsoft
  for (const okta of ["acme.okta.com", "https://acme.okta.com/"]) expect(issuerOf("okta", okta)).toEqual({ issuer: "https://acme.okta.com" });
  expect(issuerOf("oidc", "https://id.acme.com/realms/a/.well-known/openid-configuration")).toEqual({ issuer: "https://id.acme.com/realms/a" });
  for (const wrong of ["", "http://id.acme.com", "ftp://id.acme.com", "https://a:b@id.acme.com", "https://id.acme.com?x=1"]) expect(issuerOf("oidc", wrong)).toHaveProperty("why");
  expect(domainOf("@Acme.co.uk")).toBe("acme.co.uk");
  for (const wrong of ["acme", "a@acme.com", "acme.com/x", "*.com", "acme..com"]) expect(domainOf(wrong)).toBeNull();
});

test("a domain where anybody gets an email is not a team's", async () => {
  await expect(save({ way: "password", domain: "gmail.com" })).rejects.toThrow("Everybody can get an email at gmail.com.");
  await expect(save({ way: "password", domain: "acme" })).rejects.toThrow("Enter a domain, like acme.com.");
  await save({ way: "password", domain: "acme.com" });
  await save({ way: "password", domain: "" });
  expect(settings().domain).toBeUndefined();
});

test("each refusal has its sentence", () => {
  for (const code of ["off", "late", "invitation", "unverified", "unknown", "taken", "denied", "unreachable"]) expect(refusedMessage(code)).not.toBe(refusedMessage("failed"));
  expect(refusedMessage("constructor")).toBe(refusedMessage("failed"));
});

test("at Google the domain counts by Google's word that the account is the organization's, not by the email alone", async () => {
  await on("acme.com");
  const google = "https://accounts.google.com";
  const enter = async (sub, more = {}) => await provider.enter._handler(ctx(), { person: { issuer: google, subject: sub, email: `${sub}@acme.com`, name: sub, ...more }, subject: `s-${sub}`, sessionHash: `h-${sub}`, device: "Browser" });
  // Set up as Google, or by Google's address among the others.
  for (const kind of ["google", "oidc"]) {
    world.tables.serverSettings[0].provider = { ...settings().provider, kind, issuer: google };
    expect(await enter(`${kind}-private`)).toEqual({ refused: "unknown" });
    expect(await enter(`${kind}-elsewhere`, { hosted: "other.com" })).toEqual({ refused: "unknown" });
    expect(await enter(`${kind}-ours`, { hosted: "Acme.com" })).toBeNull();
  }
  // An invitation is to that email, whoever hosts it.
  await invite("lee@acme.com");
  expect(await enter("lee")).toBeNull();
});

test("the domain Google hosts the account for comes from its signed answer", async () => {
  at = person("lee", "lee@acme.com", { hd: "acme.com" });
  const back = async () => {
    const { newFlow, providerPage } = await import("../apps/web/src/lib/owner-sign-in/provider.ts");
    const flow = newFlow();
    return await whoCameBack({ kind: "google", issuer, clientId: "mates", secret: DRAFT.secret }, flow, new URLSearchParams(signInThere(await providerPage({ issuer, clientId: "mates" }, flow))));
  };
  expect(await back()).toMatchObject({ email: "lee@acme.com", hosted: "acme.com" });
  at = { ...person("lee", "lee@acme.com"), asked: { hd: "acme.com" } };
  expect((await back()).hosted).toBeUndefined();
});
