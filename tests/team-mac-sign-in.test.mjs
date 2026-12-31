import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import * as mac from "../apps/web/convex/team/mac.ts";
import { addPerson, hashOf } from "../apps/web/convex/lib/signInAccounts.ts";
import { macAsks } from "../apps/web/src/lib/owner-sign-in/mac.ts";
import { backend } from "./events-reads-db.mjs";

// The Mac app's sign-in through the browser on an own server (convex/team/mac.ts).

const SECRET = "server-secret", CODE = "a".repeat(64), VERIFIER = "the word only the app knows";
const challenge = createHash("sha256").update(VERIFIER).digest("base64url");
let world, was, account;
beforeEach(async () => {
  was = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = SECRET;
  setSystemTime(Date.parse("2026-12-29T12:00:00Z"));
  world = backend();
  const { db } = world.execution();
  const organizationId = await db.insert("organizations", { name: "Corner Bakery" });
  await db.insert("serverSettings", { name: "Corner Bakery", organizationId, way: "password" });
  account = await addPerson(world.execution(), { subject: "vera", email: "vera@example.com", firstName: "Vera", role: "member" });
});
afterEach(() => { setSystemTime(); if (was === undefined) delete process.env.FLUE_AGENT_SECRET; else process.env.FLUE_AGENT_SECRET = was; });

const as = (subject) => ({ ...world.execution(), auth: { getUserIdentity: async () => (subject ? { subject } : null) } });
const allow = async (subject = "vera", args = {}) => mac.allow._handler(as(subject), { codeHash: await hashOf(CODE), challenge, ...args });
const trade = (args = {}) => mac.trade._handler({ runMutation: (_, a) => mac.take._handler(world.execution(), a) }, { secret: SECRET, code: CODE, verifier: VERIFIER, device: "Vera's Mac", ...args });
const rows = (table) => world.tables[table] ?? [];

test("a code signs the app in once, as whoever let it in", async () => {
  await allow();
  expect(JSON.stringify(rows("signInCodes"))).not.toContain(CODE);
  const { session } = await trade();
  expect(rows("ownerSessions")).toMatchObject([{ accountId: account, device: "Vera's Mac", sessionHash: await hashOf(session) }]);
  expect(await trade()).toBeNull();
  await expect(trade({ secret: "another" })).rejects.toThrow();
});

test("without the app's word, or too late, a code is worth nothing and is gone", async () => {
  await allow();
  expect(await trade({ verifier: "a guess" })).toBeNull();
  expect(await trade()).toBeNull();
  await allow();
  setSystemTime(Date.now() + mac.CODE_MS);
  expect(await trade()).toBeNull();
  expect([rows("signInCodes"), rows("ownerSessions")]).toEqual([[], []]);
});

test("only somebody who is on the server lets an app in, and removing them in between counts", async () => {
  await expect(allow(null)).rejects.toThrow();
  await expect(allow("nobody")).rejects.toThrow();
  await expect(allow("vera", { challenge: "short" })).rejects.toThrow();
  await allow();
  const { db } = world.execution();
  await db.patch(rows("memberships")[0]._id, { status: "disabled" });
  expect(await trade()).toBeNull();
  await expect(allow()).rejects.toThrow("not on this server");
});

test("the page sends the code to this computer and nowhere else", () => {
  const state = "s".repeat(43), asks = (more = {}) => macAsks(new URLSearchParams({ challenge, state, port: "51234", ...more }));
  expect(asks().back(CODE)).toBe(`http://127.0.0.1:51234/?code=${CODE}&state=${state}`);
  for (const bad of [{ port: "80" }, { port: "1@evil.example" }, { port: "" }, { port: "70000" }, { state: "a&b" }, { challenge: "x" }]) expect(asks(bad)).toBeNull();
});

test("an iPhone's code goes to the app's own address, which the request cannot choose", () => {
  const state = "s".repeat(43), asks = (more = {}) => macAsks(new URLSearchParams({ app: "iphone", challenge, state, ...more }));
  expect(asks()).toMatchObject({ challenge, iphone: true });
  expect(asks().back(CODE)).toBe(`mates://signed-in?code=${CODE}&state=${state}`);
  expect(asks({ scheme: "evil", redirect_uri: "evil://x" }).back(CODE)).toBe(asks().back(CODE));
  for (const bad of [{ port: "51234" }, { port: "" }, { app: "" }, { app: "ipad" }, { app: "evil://" }, { state: "a&b" }, { state: "" }, { challenge: "x" }]) expect(asks(bad)).toBeNull();
  expect(macAsks(new URLSearchParams({ challenge, state, port: "51234" }))).toMatchObject({ iphone: false });
});
