import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as ownerSession from "../apps/web/convex/ownerSession.ts";
import { hashPassword } from "../apps/web/convex/lib/ownerPassword.ts";
import { resetAdmin } from "../apps/web/convex/ownerHome.ts";
import * as leaving from "../apps/web/convex/mates/leaving.ts";
import * as routines from "../apps/web/convex/mates/routines.ts";
import * as people from "../apps/web/convex/team/people.ts";
import * as server from "../apps/web/convex/team/server.ts";
import { makeFirstAdmin } from "../apps/web/convex/ownerHome.ts";
import { backend } from "./events-reads-db.mjs";

// The people of an own server (convex/team/people.ts): coming in with an
// invitation, roles, new passwords, and what stops when somebody is removed
// (convex/mates/leaving.ts).

const NAMES = ["SERVER_PASSWORD_HASH", "SERVER_TOKEN_KEY", "FLUE_AGENT_SECRET", "NEXT_PUBLIC_BASE_APP_URL", "FLUE_MATE_URL", "FLUE_MATE_TOKEN"];
const secret = "server-secret";
const NORA = "nora's own password";
const PRIYA = "priya's own password";
let saved, world, realFetch, realError, derive;
beforeEach(async () => {
  // One round in place of the app's 600,000, which owner-session.test.mjs holds it to.
  const real = crypto.subtle.deriveBits.bind(crypto.subtle);
  derive = spyOn(crypto.subtle, "deriveBits").mockImplementation((how, key, bits) => {
    if (how.iterations !== 600_000) throw new Error(`hashed with ${how.iterations} rounds`);
    return real({ ...how, iterations: 1 }, key, bits);
  });
  saved = NAMES.map((name) => process.env[name]);
  realFetch = globalThis.fetch;
  realError = console.error;
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
  Object.assign(process.env, { SERVER_TOKEN_KEY: JSON.stringify({ kty, crv, x, y, d, kid: "key-1" }), FLUE_AGENT_SECRET: secret, NEXT_PUBLIC_BASE_APP_URL: "https://mates.example.com", FLUE_MATE_URL: "http://agents.test", FLUE_MATE_TOKEN: "flue-token" });
  delete process.env.SERVER_PASSWORD_HASH;
  world = backend();
  await makeFirstAdmin(world.execution(), { id: "owner", firstName: "Nora", lastName: "Lind", email: "nora@acme.com" }, await hashPassword(NORA));
});
afterEach(() => {
  derive.mockRestore();
  globalThis.fetch = realFetch;
  console.error = realError;
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
});

let line = Promise.resolve();
const inTurn = (work) => (line = line.then(work, work));
const action = () => ({ ...world.action, runMutation: (fn, args) => inTurn(() => world.action.runMutation(fn, args)) });
const as = (subject) => ({ ...world.execution(), auth: { getUserIdentity: async () => (subject ? { subject } : null) } });

const invite = (email, role = "member", by = "owner") => people.invite._handler(as(by), { email, role });
const link = (token, purpose = "invite") => people.link._handler(world.execution(), { token, purpose });
const join = (token, args = {}) => people.join._handler(action(), { secret, token, name: "Priya Shah", password: PRIYA, device: "Browser", ...args });
const newPassword = (token, password = "another long password") => people.newPassword._handler(action(), { secret, token, password, device: "Browser" });
const change = (session, current, next) => people.changePassword._handler(action(), { secret, session, current, next });
const open = (password, email) => ownerSession.open._handler(action(), { secret, email, password, from: "10.0.0.2", device: "Mac" });
const who = async (session) => (await ownerSession.token._handler(action(), { session }))?.user ?? null;
const list = (by = "owner") => people.list._handler(as(by), {});
const account = (email) => world.tables.signInAccounts.find((row) => row.email === email);
const byProvider = () => world.execution().db.patch(world.tables.serverSettings[0]._id, { way: "provider", provider: { kind: "google", name: "", where: "", issuer: "https://accounts.google.com", clientId: "id", secret: "sealed" } });
/** Priya, invited and in. */
async function priya(role = "member", email = "priya@acme.com") {
  const { token } = await invite(email, role);
  const { session } = await join(token);
  return { session, ...account(email) };
}

test("an invitation lets one person in, with the role it names", async () => {
  const { id, token } = await invite(" Priya@Acme.com ");
  expect(await link(token)).toEqual({ email: "priya@acme.com", server: "My org", way: "password" });
  expect((await list()).at(-1)).toEqual({ id, name: "", email: "priya@acme.com", role: "member", you: false, invited: true, first: false, token });

  const both = await Promise.all([join(token), join(token, { name: "Eve" })]);
  const came = both.filter((one) => "session" in one);
  expect(came).toHaveLength(1);
  expect(await who(came[0].session)).toMatchObject({ email: "priya@acme.com" });
  expect(world.tables.memberships.map((seat) => [seat.role, seat.status])).toEqual([["owner", "active"], ["member", "active"]]);
  expect(await link(token)).toBeNull();
  expect(await join(token)).toHaveProperty("refused");
  const [first, second] = await list();
  expect(first).toMatchObject({ name: "Nora Lind", role: "admin", you: true, first: true });
  expect(second).toMatchObject({ email: "priya@acme.com", role: "member", you: false, first: false, invited: false });
  expect(JSON.stringify(world.tables)).not.toContain(PRIYA);
  expect(await open(PRIYA, "priya@acme.com")).toHaveProperty("session");
});

test("an invitation is one link per email, and is over when taken back, changed or old", async () => {
  const one = await invite("priya@acme.com");
  expect(await invite("PRIYA@acme.com", "admin")).toEqual(one);
  expect((await list()).at(-1).role).toBe("admin");
  expect(await join(`${one.token.slice(0, -1)}${one.token.endsWith("0") ? "1" : "0"}`)).toHaveProperty("refused");
  expect(await link(one.token, "password")).toBeNull();
  expect(await newPassword(one.token)).toHaveProperty("refused");
  await people.remove._handler(as("owner"), { id: one.id });
  expect(await link(one.token)).toBeNull();

  const again = await invite("priya@acme.com");
  await world.execution().db.patch(again.id, { expiresAt: Date.now() - 1 });
  expect(await link(again.token)).toBeNull();
  expect(await list()).toHaveLength(1);
  expect(await join(again.token)).toHaveProperty("refused");
  await expect(invite("nora@acme.com")).rejects.toThrow("here already");
  await expect(invite("nonsense")).rejects.toThrow("email address");
});

test("what is missing is said, and the link stays good", async () => {
  const { token } = await invite("priya@acme.com");
  expect(await join(token, { name: "  " })).toEqual({ refused: "Enter your name." });
  expect(await join(token, { password: "short" })).toHaveProperty("refused");
  await expect(join(token, { secret: "another" })).rejects.toThrow();
  expect(await join(token)).toHaveProperty("session");
});

test("only admins see and change who is here", async () => {
  const { _id: id, subject } = await priya();
  for (const by of [subject, null, "stranger"]) {
    await expect(list(by)).rejects.toThrow();
    await expect(invite("eve@acme.com", "admin", by)).rejects.toThrow();
    await expect(people.setRole._handler(as(by), { id, role: "admin" })).rejects.toThrow();
    await expect(people.newPasswordLink._handler(as(by), { id })).rejects.toThrow();
    await expect(people.remove._handler(as(by), { id })).rejects.toThrow();
  }
  await people.setRole._handler(as("owner"), { id, role: "admin" });
  expect(await list(subject)).toHaveLength(2);
});

test("nobody touches the first admin, or their own seat", async () => {
  const { _id: mine, subject } = await priya("admin");
  const first = account("nora@acme.com")._id;
  for (const id of [first, mine]) {
    await expect(people.setRole._handler(as(subject), { id, role: "member" })).rejects.toThrow();
    await expect(people.remove._handler(as(subject), { id })).rejects.toThrow();
  }
  await expect(people.newPasswordLink._handler(as(subject), { id: first })).rejects.toThrow("on the server");
  await expect(people.remove._handler(as("owner"), { id: first })).rejects.toThrow("first admin");
});

test("a new-password link works once, and signs out every device", async () => {
  const { _id: id, session } = await priya();
  const old = await people.newPasswordLink._handler(as("owner"), { id });
  const { token } = await people.newPasswordLink._handler(as("owner"), { id });
  expect(await link(old.token, "password")).toBeNull();
  expect(await link(token, "password")).toMatchObject({ email: "priya@acme.com" });
  expect(await newPassword(token, "short")).toHaveProperty("refused");
  const made = await newPassword(token);
  expect(await who(made.session)).toMatchObject({ email: "priya@acme.com" });
  expect(await who(session)).toBeNull();
  expect(await newPassword(token)).toHaveProperty("refused");
  expect(await open(PRIYA, "priya@acme.com")).toEqual({ refused: "wrong" });
  expect(await open("another long password", "priya@acme.com")).toHaveProperty("session");
});

test("the first admin's link, made on the server, works too", async () => {
  const made = JSON.stringify(await resetAdmin._handler(world.execution(), {}));
  const token = /[^"/]+-[0-9a-f]{64}/.exec(made)[0];
  const { session } = await newPassword(token);
  expect(await who(session)).toMatchObject({ id: "owner" });
});

test("somebody changes their own password: other devices go, this one stays", async () => {
  const { session } = await priya();
  const { session: mac } = await open(PRIYA, "priya@acme.com");
  expect(await change(session, "not my password", "a brand new password")).toEqual({ refused: "That is not your password." });
  expect(await change(session, PRIYA, "short")).toHaveProperty("refused");
  expect(await change("0".repeat(64), PRIYA, "a brand new password")).toEqual({ refused: "Sign in again." });
  expect(await change(session, PRIYA, "a brand new password")).toEqual({ ok: true });
  expect(await who(session)).not.toBeNull();
  expect(await who(mac)).toBeNull();
  for (let i = 0; i < 5; i++) await change(session, "a wild guess here", PRIYA);
  expect(await change(session, "a brand new password", PRIYA)).toEqual({ refused: "Too many tries. Wait 15 minutes." });
});

test("a person has the name they give themselves", async () => {
  const { subject, session } = await priya();
  await people.changeName._handler(as(subject), { name: " Priya  de Boer " });
  expect(await who(session)).toMatchObject({ firstName: "Priya", lastName: "de Boer" });
  await expect(people.changeName._handler(as(subject), { name: " " })).rejects.toThrow();
  await expect(people.changeName._handler(as(null), { name: "Eve" })).rejects.toThrow();
});

test("where the team has its own sign-in, only admins have passwords", async () => {
  const { _id: member } = await priya();
  const { _id: admin } = await priya("admin", "sam@acme.com");
  const before = await people.newPasswordLink._handler(as("owner"), { id: member });
  const { token } = await invite("lee@acme.com");
  await byProvider();
  expect(await link(token)).toMatchObject({ way: "provider" });
  expect(await join(token)).toEqual({ refused: "People sign in another way on this server." });
  expect(await newPassword(before.token)).toHaveProperty("refused");
  await expect(people.newPasswordLink._handler(as("owner"), { id: member })).rejects.toThrow("another way");
  expect(await newPassword((await people.newPasswordLink._handler(as("owner"), { id: admin })).token)).toHaveProperty("session");
});

/** Priya with something running everywhere. */
async function busy() {
  const her = await priya();
  const { organizationId } = world.tables.serverSettings[0];
  const { userId } = her;
  const mateId = world.tables.mates?.find((mate) => mate.ownerId === userId)?._id ?? world.add("mates", { organizationId, ownerId: userId, name: "Pip" })._id;
  const own = { organizationId, ownerId: userId };
  world.add("mateRoutines", { mateId, organizationId, title: "News", prompt: "Read", status: "active", nextRunAt: 1, schedule: { kind: "interval", minutes: 5 }, pending: { occurrenceAt: 1 } });
  world.add("mateMacCalls", { mateId, ...own, macId: "m", op: "x", args: "{}", status: "waiting", createdAt: 1 });
  world.add("mateTelegramChats", { ...own, chatId: "1", mateId });
  world.add("pushDevices", { userId, token: "t", platform: "ios", lastSeenAt: 1 });
  world.add("matePhoneNumbers", { ...own, mateId, status: "active", phoneNumber: "+3100" });
  world.add("mateWorkspaces", { organizationId, userId, sandboxId: "boat:b1", status: "running", updatedAt: 1 });
  world.add("mateChannelMembers", { organizationId, channelId: "mateChannels:c1", principalId: `casuro:${organizationId}:agent:${mateId}`, kind: "agent", mateId });
  const app = world.add("microApps", { organizationId, createdBy: userId, name: "Tracker", status: "live" });
  world.add("microAppSessions", { appId: app._id, organizationId, createdBy: userId, stage: "ready" });
  return { ...her, organizationId, mateId, appId: app._id };
}

test("removing somebody signs them out, stops what runs, and keeps what they made", async () => {
  const her = await busy();
  const { mac } = { mac: (await open(PRIYA, "priya@acme.com")).session };
  await people.newPasswordLink._handler(as("owner"), { id: her._id });
  const seats = world.tables.organizations[0].memberCount;
  world.scheduled.length = 0;
  await people.remove._handler(as("owner"), { id: her._id });

  expect(await who(her.session)).toBeNull();
  expect(await who(mac)).toBeNull();
  expect(await open(PRIYA, "priya@acme.com")).toEqual({ refused: "wrong" });
  expect(await list()).toHaveLength(1);
  expect(world.tables.memberships.find((seat) => seat.userId === her.userId).status).toBe("disabled");
  expect(world.tables.users.find((user) => user._id === her.userId).clerkId).toBeUndefined();
  expect(world.tables.organizations[0].memberCount).toBe(seats - 1);
  expect(world.tables.mateRoutines[0]).toMatchObject({ status: "paused" });
  for (const table of ["mateMacCalls", "mateTelegramChats", "pushDevices", "signInLinks"]) expect(world.tables[table]).toEqual([]);
  expect(world.tables.mates.some((mate) => mate._id === her.mateId)).toBe(true);
  expect(world.tables.microApps).toHaveLength(1);
  const jobs = world.scheduled.map((job) => job.name);
  for (const job of ["mates/phoneActions:releaseNow", "mates/requests:closeForPerson", "mates/boardWork:mateGone", "mates/leaving:stopOutside"]) expect(jobs).toContain(job);
  // They may come back: no chat is deleted (that is for an account that is, account-deletion-outside.test.mjs).
  for (const job of ["mates/leaving:forget", "mates/mateProfiles:drop"]) expect(jobs).not.toContain(job);

  // A token they still hold, and a turn that was still going, get nowhere.
  await expect(people.changeName._handler(as(her.subject), { name: "Eve" })).rejects.toThrow();
  expect(await routines.seedForRoutine._handler(world.execution(), { mateId: her.mateId })).toBeNull();
  await expect(routines.createForAgent._handler(world.execution(), { mateId: her.mateId, secret, title: "a", prompt: "b", schedule: { kind: "interval", minutes: 5 } })).rejects.toThrow("no longer");
});

test("their turns are stopped before their computer is deleted, and tried again when it fails", async () => {
  const her = await busy();
  const person = { organizationId: her.organizationId, userId: her.userId };
  const asked = [];
  let down = true;
  globalThis.fetch = async (url, init) => {
    asked.push({ path: url.replace("http://agents.test", ""), body: init.body && JSON.parse(init.body), auth: init.headers.Authorization });
    if (url.includes("/abort")) return new Response("", { status: 404 });
    return new Response("", { status: down ? 502 : 200 });
  };
  const said = [];
  console.error = (text) => said.push(text);

  // Somebody who is here is left alone.
  await leaving.stopOutside._handler(action(), { ...person, attempt: 0 });
  expect(asked).toEqual([]);

  await people.remove._handler(as("owner"), { id: her._id });
  world.scheduled.length = 0;
  await leaving.stopOutside._handler(action(), { ...person, attempt: 0 });
  const session = world.tables.microAppSessions[0]._id;
  const turn = (agent, id) => `/agents/${agent}/${encodeURIComponent(id)}/abort`;
  expect(asked.map((one) => one.path)).toEqual([turn("mate", her.mateId), turn("mate", `ch:mateChannels:c1:ag:${her.mateId}`), turn("micro-app-builder", session), "/jobs/mate-computer-delete"]);
  expect(asked.at(-1)).toMatchObject({ body: { key: `${her.organizationId}:${her.userId}`, sandboxId: "boat:b1" }, auth: "Bearer flue-token" });
  expect(world.scheduled).toEqual([{ name: "mates/leaving:stopOutside", args: { ...person, attempt: 1 } }]);
  expect(said).toHaveLength(1);
  expect(world.tables.mateWorkspaces[0].sandboxId).toBe("boat:b1");

  down = false;
  world.scheduled.length = 0;
  await leaving.stopOutside._handler(action(), { ...person, attempt: 1 });
  expect(world.scheduled).toEqual([]);
  expect(world.tables.mateWorkspaces[0]).toMatchObject({ status: "off" });
  expect(world.tables.mateWorkspaces[0].sandboxId).toBeUndefined();
});

test("what others waited on from them, and what they asked of others, is closed", async () => {
  const { userId, organizationId, mateId, _id } = await busy();
  const channelId = world.add("mateChannels", { organizationId, name: "team", createdBy: "x", createdAt: 1, headSeq: 0 })._id;
  const nora = world.tables.users[0]._id;
  const base = { organizationId, channelId, contextId: "c", depth: 0, askerKind: "user", question: "?", state: "working", open: true, turns: 0, chargeTo: nora, createdAt: 1, updatedAt: 1 };
  const other = world.add("mates", { organizationId, ownerId: nora, name: "Max" })._id;
  const toHer = world.add("mateRequests", { ...base, askerId: `casuro:${organizationId}:user:${nora}`, askerUserId: nora, targetMateId: mateId, targetUserId: userId });
  const byHer = world.add("mateRequests", { ...base, askerId: `casuro:${organizationId}:user:${userId}`, askerUserId: userId, targetMateId: other, targetUserId: nora });
  await people.remove._handler(as("owner"), { id: _id });
  await world.drain(["mates/requests:closeForPerson"]);
  expect(toHer).toMatchObject({ state: "failed", open: false });
  expect(byHer).toMatchObject({ state: "canceled", open: false });
});

test("somebody who is let in again finds their mates as they were", async () => {
  const her = await busy();
  await people.remove._handler(as("owner"), { id: her._id });
  const { token } = await invite("priya@acme.com");
  const { session } = await join(token);
  expect(await who(session)).toMatchObject({ email: "priya@acme.com" });
  expect(account("priya@acme.com").userId).toBe(her.userId);
  expect(world.tables.memberships.filter((seat) => seat.userId === her.userId).map((seat) => seat.status)).toEqual(["active"]);
  expect(await routines.seedForRoutine._handler(world.execution(), { mateId: her.mateId })).toMatchObject({ mateId: her.mateId });
});

test("an open page or app is told when its own session is over, and only then", async () => {
  const her = await priya();
  const { session: mac } = await open(PRIYA, "priya@acme.com");
  const sidOf = async (session) => JSON.parse(Buffer.from((await ownerSession.token._handler(action(), { session })).token.split(".")[1], "base64url")).sid;
  const [page, app] = [await sidOf(her.session), await sidOf(mac)];
  const here = (sid) => server.here._handler({ ...world.execution(), auth: { getUserIdentity: async () => ({ subject: her.subject, sid }) } }, {});
  expect([await here(page), await here(app)]).toEqual([true, true]);
  // Another password leaves only the page it was changed on.
  await change(her.session, PRIYA, "a new long password");
  expect([await here(page), await here(app)]).toEqual([true, false]);
  await people.remove._handler(as("owner"), { id: her._id });
  expect(await here(page)).toBe(false);
  expect(await here(undefined)).toBe(true); // a token from before sessions were named
});

test("links an admin made end with their seat, and with their role", async () => {
  for (const end of [(id) => people.remove._handler(as("owner"), { id }), (id) => people.setRole._handler(as("owner"), { id, role: "member" })]) {
    const eve = await priya("admin", "eve@acme.com"), sam = await priya("member", "sam@acme.com");
    const back = await invite("eve.again@acme.com", "admin", eve.subject);
    const { token: password } = await people.newPasswordLink._handler(as(eve.subject), { id: sam._id });
    const kept = await invite("lee@acme.com");
    await end(eve._id);
    expect(await link(back.token)).toBeNull();
    expect(await join(back.token)).toHaveProperty("refused");
    expect(await link(password, "password")).toBeNull();
    expect(await link(kept.token)).toMatchObject({ email: "lee@acme.com" });
    // The next round starts afresh.
    for (const email of ["eve@acme.com", "sam@acme.com"]) if (account(email)) await people.remove._handler(as("owner"), { id: account(email)._id });
  }
});
