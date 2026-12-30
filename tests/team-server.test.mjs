import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { pbkdf2Sync } from "node:crypto";
import * as ownerSession from "../apps/web/convex/ownerSession.ts";
import { addPerson, endSessions } from "../apps/web/convex/lib/signInAccounts.ts";
import { hashPassword } from "../apps/web/convex/lib/ownerPassword.ts";
import { linkOf, linkToken } from "../apps/web/convex/lib/signInLinks.ts";
import { resetAdmin } from "../apps/web/convex/ownerHome.ts";
import * as server from "../apps/web/convex/team/server.ts";
import { backend } from "./events-reads-db.mjs";

// A server nobody is on yet: the one-time password, the first admin, and
// others signing in beside them (convex/team/server.ts, ownerSession.ts).

const NAMES = ["SERVER_PASSWORD_HASH", "ONE_TIME_PASSWORD_HASH", "SERVER_TOKEN_KEY", "FLUE_AGENT_SECRET", "NEXT_PUBLIC_BASE_APP_URL"];
const ONE_TIME = "abcde-fghjk-mnpqr-23456";
const secret = "server-secret";
const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
let saved, world, fewer;
beforeEach(() => {
  // The app asks for the full rounds, or the 1000 of the one-time password's hash here; 1000 are done.
  const { deriveBits } = crypto.subtle;
  fewer = spyOn(crypto.subtle, "deriveBits").mockImplementation((how, ...rest) => {
    expect([1000, 600_000]).toContain(how.iterations);
    return deriveBits.call(crypto.subtle, { ...how, iterations: 1000 }, ...rest);
  });
  saved = NAMES.map((name) => process.env[name]);
  Object.assign(process.env, {
    ONE_TIME_PASSWORD_HASH: `pbkdf2-sha256:1000:00ff:${pbkdf2Sync(ONE_TIME, Buffer.from("00ff", "hex"), 1000, 32, "sha256").toString("hex")}`,
    SERVER_TOKEN_KEY: JSON.stringify({ kty, crv, x, y, d, kid: "key-1" }),
    FLUE_AGENT_SECRET: secret,
    NEXT_PUBLIC_BASE_APP_URL: "https://mates.example.com",
  });
  delete process.env.SERVER_PASSWORD_HASH;
  world = backend();
});
afterEach(() => {
  fewer.mockRestore();
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
});

// Convex runs mutations as if one after another; the queue here does the same.
let line = Promise.resolve();
const inTurn = (work) => (line = line.then(work, work));
const action = () => ({ ...world.action, runMutation: (fn, args) => inTurn(() => world.action.runMutation(fn, args)) });

const NORA = { name: "Nora  Lind", email: " Nora@Acme.com ", password: "nora's own password" };
const check = (password) => server.checkOneTime._handler(action(), { secret, password, from: "10.0.0.1" });
const create = (args = {}) => server.createAdmin._handler(action(), { secret, oneTime: ONE_TIME, from: "10.0.0.1", device: "Browser", ...NORA, ...args });
const open = (password, email = "nora@acme.com") => ownerSession.open._handler(action(), { secret, email, password, from: "10.0.0.2", device: "Browser" });
const token = (session) => ownerSession.token._handler(action(), { session });
const face = () => server.face._handler(world.execution(), {});
const as = (subject) => ({ ...world.execution(), auth: { getUserIdentity: async () => ({ subject }) } });
const join = async (email, subject, role = "member") =>
  addPerson(world.execution(), { subject, email, firstName: "Priya", role, passwordHash: await hashPassword("priya's own password") });

test("the one-time password makes the first admin, and is over then", async () => {
  expect(await face()).toEqual({ started: false, name: "Mates", way: "password" });
  expect(await check("wrong")).toEqual({ refused: "wrong" });
  expect(await check(" ABCDE fghjk mnpqr 23456 ")).toEqual({ ok: true });
  expect(await open(ONE_TIME)).toEqual({ refused: "wrong" }); // it opens no session

  fewer.mockClear();
  const { session } = await create();
  // The hash made for the new password is a full one.
  expect(fewer.mock.calls.map(([{ iterations }]) => iterations)).toContain(600_000);
  expect(await token(session)).toMatchObject({ user: { id: "owner", firstName: "Nora", lastName: "Lind", email: "nora@acme.com" } });
  expect(await check(ONE_TIME)).toEqual({ refused: "done" });
  expect(await create({ email: "eve@evil.com" })).toEqual({ refused: "done" });
  expect(world.tables.signInAccounts).toHaveLength(1);
  expect(JSON.stringify(world.tables)).not.toContain(NORA.password);
  expect(await face()).toMatchObject({ started: true });
  expect(await open(NORA.password, "")).toEqual({ refused: "wrong" }); // the password alone is not enough
  expect(await open(NORA.password, "NORA@acme.com")).toHaveProperty("session");
});

test("two who hold the one-time password at once make one admin", async () => {
  const made = await Promise.all([create(), create({ name: "Eve", email: "eve@evil.com" })]);
  expect(made.filter((one) => "session" in one)).toHaveLength(1);
  expect(world.tables.signInAccounts).toHaveLength(1);
  expect(world.tables.users).toHaveLength(1);
});

test("what is missing is said, and wrong one-time passwords are counted", async () => {
  expect(await create({ name: " " })).toMatchObject({ refused: "invalid" });
  expect(await create({ email: "nora" })).toMatchObject({ refused: "invalid" });
  expect(await create({ password: "short" })).toMatchObject({ refused: "invalid" });
  await expect(create({ secret: "another" })).rejects.toThrow();
  for (let i = 0; i < 5; i++) expect(await check("wrong")).toEqual({ refused: "wrong" });
  expect(await create()).toMatchObject({ refused: "wait" });
});

test("the admin names the server and goes through the first-start screens; nobody else can", async () => {
  await create();
  await join("priya@acme.com", "priya");
  expect(await server.mine._handler(as("owner"), {})).toEqual({ name: "My org", step: "name" });
  await server.rename._handler(as("owner"), { name: " Acme " });
  await server.goTo._handler(as("owner"), {});
  expect(await server.mine._handler(as("owner"), {})).toEqual({ name: "Acme", step: undefined });
  expect((await face()).name).toBe("Acme");
  expect(await server.mine._handler(as("priya"), {})).toBeNull();
  await expect(server.rename._handler(as("priya"), { name: "Mine" })).rejects.toThrow("Only an admin");
  await expect(server.goTo._handler(world.execution(), {})).rejects.toThrow();
});

test("each person signs in as themselves, and with a provider only admins have a password", async () => {
  await create();
  await join("priya@acme.com", "priya");
  const { session } = await open("priya's own password", "Priya@acme.com");
  expect((await token(session)).user).toMatchObject({ id: "priya", email: "priya@acme.com" });
  expect(await open("priya's own password", "")).toEqual({ refused: "wrong" });
  expect(await open(NORA.password, "priya@acme.com")).toEqual({ refused: "wrong" });
  world.tables.serverSettings[0].way = "provider";
  expect(await open("priya's own password", "priya@acme.com")).toEqual({ refused: "wrong" });
  expect(await open(NORA.password, "nora@acme.com")).toHaveProperty("session");
  await expect(join("PRIYA@acme.com", "again")).rejects.toThrow("here already");
});

test("a seat that is gone, or sessions ended, end every token", async () => {
  await create();
  const accountId = await join("priya@acme.com", "priya");
  const [one, two] = [(await open("priya's own password", "priya@acme.com")).session, (await open("priya's own password", "priya@acme.com")).session];
  await endSessions(world.execution(), accountId, world.tables.ownerSessions.at(-1).sessionHash);
  expect(await token(one)).toBeNull();
  expect(await token(two)).not.toBeNull();
  world.tables.memberships.at(-1).status = "disabled";
  expect(await token(two)).toBeNull();
  expect(await open("priya's own password", "priya@acme.com")).toEqual({ refused: "wrong" });
});

test("the first admin's reset link is good for a password and nothing else, for a day", async () => {
  expect(await resetAdmin._handler(world.execution(), {})).toBeNull();
  await create();
  const token = await resetAdmin._handler(world.execution(), {});
  const db = world.execution();
  const link = await linkOf(db, token, "password");
  expect(link).toMatchObject({ email: "nora@acme.com", accountId: world.tables.signInAccounts[0]._id });
  expect(await linkOf(db, token, "invite")).toBeNull();
  expect(await linkOf(db, `${link._id}-${"0".repeat(64)}`, "password")).toBeNull();
  expect(await linkToken(link._id)).toBe(token); // the same one again
  link.expiresAt = Date.now() - 1;
  expect(await linkOf(db, token, "password")).toBeNull();
});
