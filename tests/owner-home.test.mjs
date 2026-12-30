import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash, pbkdf2Sync } from "node:crypto";
import { EXECUTIVE_ASSISTANT } from "../apps/web/convex/mates/defaults.ts";
import * as ownerSession from "../apps/web/convex/ownerSession.ts";
import { ensure } from "../apps/web/convex/ownerHome.ts";
import { backend } from "./events-reads-db.mjs";

// The one owner is never asked to make an organization: they have one from
// the first sign-in on, whether from a browser or the Mac app
// (convex/ownerHome.ts).

const NAMES = ["SERVER_PASSWORD_HASH", "SERVER_TOKEN_KEY", "FLUE_AGENT_SECRET", "OWNER_NAME", "OWNER_EMAIL", "NEXT_PUBLIC_BASE_APP_URL"];
let saved, world;
beforeEach(async () => {
  saved = NAMES.map((name) => process.env[name]);
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
  Object.assign(process.env, {
    SERVER_PASSWORD_HASH: `pbkdf2-sha256:1000:00ff:${pbkdf2Sync("the right password", Buffer.from("00ff", "hex"), 1000, 32, "sha256").toString("hex")}`,
    SERVER_TOKEN_KEY: JSON.stringify({ kty, crv, x, y, d, kid: "key-1" }),
    FLUE_AGENT_SECRET: "server-secret",
    NEXT_PUBLIC_BASE_APP_URL: "https://mates.example.com",
  });
  delete process.env.OWNER_NAME;
  delete process.env.OWNER_EMAIL;
  world = backend();
});
afterEach(() => NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; }));

// Convex runs mutations as if one after another; the queue here does the same.
let line = Promise.resolve();
const inTurn = (work) => (line = line.then(work, work));
const ctx = () => ({ ...world.action, runMutation: (fn, args) => inTurn(() => world.action.runMutation(fn, args)) });
const open = (device = "Browser") => ownerSession.open._handler(ctx(), { secret: "server-secret", email: "owner@mates.example.com", password: "the right password", from: "10.0.0.1", device });
const token = (session) => ownerSession.token._handler(ctx(), { session });

const oneHome = (name = "My org") => {
  expect(world.tables.users).toHaveLength(1);
  expect(world.tables.organizations).toEqual([expect.objectContaining({ name, memberCount: 1 })]);
  const [user] = world.tables.users, [org] = world.tables.organizations;
  expect(world.tables.memberships).toEqual([expect.objectContaining({ orgId: org._id, userId: user._id, role: "owner", status: "active" })]);
};

test("the first sign-in makes the owner, one organization with their seat, and its first mate", async () => {
  await open();
  oneHome();
  expect(world.tables.users[0]).toMatchObject({ clerkId: "owner", email: "owner@mates.example.com", firstName: "Owner" });
  expect(world.tables.organizations[0].slug).toBe("my-org");
  expect(world.tables.mates).toEqual([expect.objectContaining({ organizationId: world.tables.organizations[0]._id, name: EXECUTIVE_ASSISTANT.name })]);
});

test("a second sign-in, and every token, make nothing more, renamed or not", async () => {
  await open();
  world.tables.organizations[0].name = "Studio";
  const { session } = await open("Vera's Mac");
  expect(await token(session)).not.toBeNull();
  await ensure._handler(world.execution(), {});
  oneHome("Studio");
  expect(world.tables.mates).toHaveLength(1);
});

test("two sign-ins at once make one", async () => {
  await Promise.all([open(), open("Vera's Mac")]);
  expect(world.tables.ownerSessions).toHaveLength(2);
  oneHome();
  expect(world.tables.mates).toHaveLength(1);
});

const sha = (text) => createHash("sha256").update(text).digest("hex");

test("a server from before there were accounts moves over with its next token: same person, same sessions", async () => {
  // As it was: signed in twice, once with a password since changed, a row and an organization, and no account.
  const user = world.add("users", { clerkId: "owner", email: "owner@mates.example.com", firstName: "Vera" });
  const org = world.add("organizations", { name: "Studio", plan: "enterprise", memberCount: 1 });
  world.add("memberships", { orgId: org._id, userId: user._id, role: "owner", status: "active" });
  const [good, old] = ["a".repeat(64), "b".repeat(64)];
  const row = (session, mark) => world.add("ownerSessions", { sessionHash: sha(session), device: "Vera's Mac", passwordMark: sha(mark), expiresAt: Date.now() + 1e9 });
  row(good, process.env.SERVER_PASSWORD_HASH);
  row(old, "another password's hash");
  expect(await token(good)).toMatchObject({ user: { id: "owner", firstName: "Vera", email: "owner@mates.example.com" } });
  expect(await token(old)).toBeNull();
  expect(world.tables.signInAccounts).toEqual([expect.objectContaining({ subject: "owner", userId: user._id })]);
  expect(world.tables.serverSettings).toEqual([expect.objectContaining({ organizationId: org._id, way: "password" })]);
  expect(world.tables.serverSettings[0].step).toBeUndefined(); // no first-start screens for them
  oneHome("Studio");
  // From now on the password is the account's own.
  process.env.SERVER_PASSWORD_HASH = "";
  expect(await open()).toHaveProperty("session");
});

test("an organization the owner made by hand stays the only one", async () => {
  const user = world.add("users", { clerkId: "owner", email: "owner@mates.example.com" });
  const org = world.add("organizations", { name: "By hand", plan: "enterprise", memberCount: 1 });
  world.add("memberships", { orgId: org._id, userId: user._id, role: "owner", status: "active" });
  const { session } = await open();
  await token(session);
  oneHome("By hand");
});

test("the setup step says whether somebody is here", async () => {
  const setup = () => ensure._handler(world.execution(), {});
  const hash = process.env.SERVER_PASSWORD_HASH;
  delete process.env.SERVER_PASSWORD_HASH;
  expect(await setup()).toEqual({ started: false });
  process.env.SERVER_PASSWORD_HASH = hash;
  expect(await setup()).toEqual({ started: true, made: "owner@mates.example.com" });
  expect(await setup()).toEqual({ started: true });
});
