import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";
import { backend } from "./events-reads-db.mjs";

// Somebody new signs in from the Mac app (electron/cloud/own-organization.cjs). Who they are, what they belong to and what is made for
// them is answered by the server's real handlers, on an in-memory database; the rest is the usual stand-in.

setDefaultTimeout(30_000);
const secrets = { encrypt: (t) => t, decrypt: (t) => t };
const USER = "core/users/main:getUser", LIST = "core/organizations/index:listForUser", OPEN = "core/organizations/utils:getSelectedAccount";
const SYNC = "core/users/main:syncUserFromClerk", OWN = "core/organizations/main:ensureOwnOrganization";
const NONE = "Your account has no organization yet. Open Mates Cloud to make one";
let dir, s, w, all, fails;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-new-"));
  all = []; fails = null;
  s = standIn();
  w = backend({}, { identity: { subject: "user_1", email: "ada@example.com", emailVerified: true } });
  s.db[USER] = null; s.db[LIST] = []; s.db["mates/index:list"] = [];
  s.db[OPEN] = (args) => real(OPEN, args);
  s.does = async (name, args) => {
    if (name === OWN && fails) throw fails;
    if (name !== SYNC && name !== OWN) return null;
    try { return await (name === SYNC ? w.action.runAction(name, args) : w.action.runMutation(name, args)); } finally { await tell(); }
  };
});
afterEach(async () => { for (const c of all) await c.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const real = (name, args) => w.action.runQuery(name, args);
/** What the server has, told to whoever follows it. */
async function tell() {
  const user = await real(USER, { clerkId: "user_1" });
  s.set(USER, user);
  if (user) s.set(LIST, await real(LIST, { userId: user._id }));
  const [mate] = w.tables.mates ?? [];
  s.set("mates/index:spendStanding", mate ? await real("mates/index:spendStanding", { mateId: mate._id }) : null);
  s.set("mates/index:list", mate ? [s.mate(mate._id, { organizationId: mate.organizationId })] : []);
}
const organizations = () => w.tables.organizations ?? [];
async function signIn({ place = dir, wait = true, lostAfter } = {}) {
  const c = createCloud({ dir: place, secrets, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, lostAfter, openLink: (url) => s.opened.push(url) });
  all.push(c);
  c.start();
  const before = s.opened.length, done = c.signIn();
  await until(() => s.opened.length > before, "the browser");
  c.openUrl(s.back());
  await done;
  if (wait) await until(() => c.state().link === "ready", "the account");
  return c;
}
/** The person was here before, and belongs to these. */
const known = (user = {}) => w.add("users", { clerkId: "user_1", email: "ada@example.com", firstName: "Ada", ...user });
const belongs = (user, name, status) => { const org = w.add("organizations", { name, plan: "start", memberCount: 1 }); w.add("memberships", { orgId: org._id, userId: user._id, role: "member", status }); return org; };

test("somebody new gets an organization of their own, with nothing to do for it", async () => {
  const c = await signIn();
  expect(c.state().account).toMatchObject({ workspace: "Default organization", blocked: null });
  expect(c.state().account.workspaceId).toBe(organizations()[0]._id);
  expect(organizations()).toHaveLength(1);
  expect(w.tables.memberships).toMatchObject([{ role: "owner", status: "active" }]);
  expect(c.signedIn()).toBe(true);
});

test("two Macs at once make one", async () => {
  const other = fs.mkdtempSync(path.join(dir, "other-")), first = await signIn(), before = organizations().length;
  const second = await signIn({ place: other });
  expect([before, organizations().length]).toEqual([1, 1]);
  expect(second.state().account.workspaceId).toBe(first.state().account.workspaceId);
  await Promise.all([1, 2].map(() => w.action.runMutation(OWN, {})));
  expect(organizations()).toHaveLength(1);
});

test("somebody invited is made no other, and is in theirs once they said yes on the web", async () => {
  const acme = belongs(known(), "Acme", "invited");
  w.add("invites", { orgId: acme._id, invitedUserId: w.tables.users[0]._id, invitedByUserId: w.tables.users[0]._id, membershipId: w.tables.memberships[0]._id, email: "ada@example.com", role: "member", token: "t", status: "open", expiresAt: Date.now() + 60_000, createdAt: 1 });
  const c = await signIn();
  expect(c.state().account.blocked).toBe(NONE);
  await w.action.runMutation("communication/emails/invites:join", { orgId: acme._id });
  s.set(OPEN, acme); await tell();
  await until(() => c.state().account?.workspace === "Acme", "the organization");
  expect(c.state().account).toMatchObject({ workspace: "Acme", blocked: null });
  expect(organizations()).toHaveLength(1);
  expect(s.called(OWN)).toHaveLength(0);
});

test("somebody whose place was switched off is made no other", async () => {
  belongs(known(), "Acme", "suspended");
  const c = await signIn();
  expect(c.state().account.blocked).toBe(NONE);
  expect(c.state().account.retry).toBeUndefined();
  expect(s.called(OWN)).toHaveLength(0);
});

test("somebody the server gives no organization is told so, and is not offered to try again", async () => {
  known({ suspendedAt: 1 });
  const c = await signIn();
  expect(c.state().account.blocked).toBe("This email address cannot be used to sign up.");
  expect(c.state().account.retry).toBeUndefined();
  expect(organizations()).toHaveLength(0);
  await expect(c.settings.get("members")).rejects.toThrow("This email address cannot be used to sign up.");
  expect(s.called(OWN)).toHaveLength(1);
});

test("a server that cannot make one: the way to the web, and another try", async () => {
  fails = new Error(`[CONVEX M(${OWN})] Could not find public function for '${OWN}'.`);
  const c = await signIn();
  expect(c.state().account).toMatchObject({ blocked: NONE, retry: true });
  await expect(c.makeOrganization()).rejects.toThrow(NONE);
  expect(c.state().link).toBe("ready");
  fails = null;
  const going = c.makeOrganization();
  expect(c.state().link).toBe("connecting");
  await going;
  expect(c.state().account).toMatchObject({ workspace: "Default organization", blocked: null });
  expect(c.state().account.retry).toBeUndefined();
});

test("out of reach at that moment, it is made once Mates is back", async () => {
  let cut = true;
  const does = s.does;
  s.does = async (name, args) => { if (name === SYNC && cut) { cut = false; const v = await does(name, args); s.reach(false); return v; } return does(name, args); };
  const c = await signIn({ wait: false, lostAfter: 50 });
  await until(() => s.down && c.state().link === "offline");
  expect(organizations()).toHaveLength(0);
  expect(c.state().account.blocked).toBe(null);
  await expect(c.makeOrganization()).rejects.toThrow("There is no connection to Mates Cloud");
  s.reach(true);
  await until(() => c.state().link === "ready");
  expect(c.state().account.workspace).toBe("Default organization");
  expect(organizations()).toHaveLength(1);
});

test("a settings page asks for the organization again, and opens", async () => {
  s.db["core/users/memberships:listForOrg"] = s.db["core/users/index:getByIds"] = s.db["communication/emails/invites:pendingForOrg"] = [];
  fails = new Error("Server Error");
  const c = await signIn();
  await expect(c.settings.get("members")).rejects.toThrow(NONE);
  fails = null;
  expect(await c.settings.get("members")).toBeTruthy();
  expect(c.state().account.workspace).toBe("Default organization");
});

test("signed out while it is being made, nothing is said of it", async () => {
  let go;
  const does = s.does;
  s.does = async (name, args) => { if (name === OWN) await new Promise((r) => { go = r; }); return does(name, args); };
  const c = await signIn({ wait: false });
  await until(() => go);
  expect(c.state().link).toBe("connecting");
  const waits = c.makeOrganization();
  waits.catch(() => {});
  await c.signOut();
  await expect(waits).rejects.toThrow();
  go();
  expect(c.state().link).not.toBe("ready");
});

test("a reason is said as the server gives it, with no step where none is needed", async () => {
  const c = await signIn();
  s.set("mates/index:spendStanding", { canSpend: false, blockedReason: "Out of credits", available: 0 });
  await until(() => c.state().account.blocked, "the reason");
  expect(c.state().account.blocked).toBe("Out of credits");
  expect(c.state().account.step).toBeUndefined();
  await c.takeStep();
  expect(s.opened).toHaveLength(1); // the sign-in alone
});
