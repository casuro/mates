import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { backend } from "./events-reads-db.mjs";
import * as users from "../apps/web/convex/core/users/main.ts";
import * as memberships from "../apps/web/convex/core/users/memberships.ts";
import { registerClerkWebhookRoutes } from "../apps/web/convex/integrations/webhooks/clerkWebhook.js";

// Who a person is comes from their Clerk session (ctx.auth), never from an
// argument. Before this, every function below took a Clerk id, an email or
// a user id from whoever called it, with no session at all: anyone could
// link their own Clerk login to someone else's row (or to an ATS-synced
// person's row, by email alone), activate that person's memberships, and
// read any user or member list. Sign-in itself must keep working: a first
// sign-in makes the row, an ATS-synced person signing in with the same
// verified email is linked, and Clerk's signed webhook syncs.

/**
 * Acme, an organization with an active admin (the victim), a plain member
 * and an ATS-synced admin who has never signed in; the attacker has their
 * own organization.
 */
function world() {
  const b = backend({ organizations: [{ name: "Acme" }, { name: "Evil" }] });
  const [acme, evil] = b.tables.organizations.map((o) => o._id);
  const person = (fields, orgId, role, status = "active") => {
    const userId = b.add("users", { syncedAt: 1, ...fields })._id;
    const membershipId = b.add("memberships", { orgId, userId, status, role, createdAt: 1 })._id;
    return { userId, membershipId };
  };
  const victim = person({ clerkId: "clerk_victim", email: "victim@acme.com", firstName: "Vic" }, acme, "admin");
  const colleague = person({ clerkId: "clerk_colleague", email: "colleague@acme.com", firstName: "Col" }, acme, "member");
  const ats = person({ email: "ats@acme.com", firstName: "Ada", source: "external" }, acme, "admin", "external");
  b.add("userExternalAccounts", { userId: ats.userId, organizationId: acme, externalObject: "user" });
  const attacker = person({ clerkId: "clerk_attacker", email: "attacker@evil.com" }, evil, "owner");

  /** A query or mutation as this Clerk identity (null: signed out). */
  const as = (identity) => ({ ...b.execution(), auth: { getUserIdentity: async () => identity } });
  /** An action as this identity: as in Convex, what it runs runs as them too. */
  const actingAs = (identity) => {
    const run = async (fn, args) => {
      const [path, name] = getFunctionName(fn).split(":");
      const functions = await import(`../apps/web/convex/${path}.ts`);
      return functions[name]._handler(as(identity), args);
    };
    return { ...b.action, auth: { getUserIdentity: async () => identity }, runQuery: run, runMutation: run };
  };
  const row = (id) => b.tables.users.find((u) => u._id === id);
  const seat = (id) => b.tables.memberships.find((m) => m._id === id);
  return { b, acme, evil, victim, colleague, ats, attacker, as, actingAs, row, seat };
}

const ATTACKER = { subject: "clerk_attacker", email: "attacker@evil.com", emailVerified: true };
const VICTIM = { subject: "clerk_victim", email: "victim@acme.com", emailVerified: true };
const COLLEAGUE = { subject: "clerk_colleague", email: "colleague@acme.com", emailVerified: true };

/** What the shipped iPhone app and the web app send to syncUserFromClerk. */
const syncArgs = (clerkId, email) => ({ clerkId, email, firstName: "Mallory", lastName: null, imageUrl: null });

const settle = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));

// ---------------------------------------------------------------------------
// The holes. Each of these passes only once the hole is closed.

test("linkUserToClerk cannot be called from outside (finding 1)", () => {
  expect(users.linkUserToClerk?.isPublic).not.toBe(true);
});

test("createUser cannot be called from outside, and no sign-in takes a row by naming its email (finding 2)", async () => {
  expect(users.createUser?.isPublic).not.toBe(true);
  const w = world();
  // The attacker's own session, naming the victim's and the ATS person's emails.
  await settle(users.syncUserFromClerk._handler(w.actingAs(ATTACKER), syncArgs("clerk_attacker", "victim@acme.com")));
  await settle(users.syncUserFromClerk._handler(w.actingAs(ATTACKER), syncArgs("clerk_attacker", "ats@acme.com")));
  expect(w.row(w.victim.userId).clerkId).toBe("clerk_victim");
  expect(w.row(w.ats.userId).clerkId).toBeUndefined();
  expect(w.seat(w.ats.membershipId).status).toBe("external");
});

test("syncUserFromClerk takes no one's row without that person's session (finding 3)", async () => {
  const w = world();
  // Signed out, naming the ATS person: refused, nothing linked or activated.
  const signedOut = await settle(users.syncUserFromClerk._handler(w.actingAs(null), syncArgs("clerk_attacker", "ats@acme.com")));
  expect(signedOut.error).toBeDefined();
  // Signed in as the attacker, naming the victim's Clerk id: refused.
  const otherId = await settle(users.syncUserFromClerk._handler(w.actingAs(ATTACKER), syncArgs("clerk_victim", "victim@acme.com")));
  expect(otherId.error).toBeDefined();
  expect(w.row(w.ats.userId).clerkId).toBeUndefined();
  expect(w.seat(w.ats.membershipId).status).toBe("external");
  expect(w.row(w.victim.userId).firstName).toBe("Vic");
});

test("an email that Clerk has not verified links to no one (finding 3)", async () => {
  const w = world();
  const unverified = { subject: "clerk_new", email: "ats@acme.com", emailVerified: false };
  const result = await settle(users.syncUserFromClerk._handler(w.actingAs(unverified), syncArgs("clerk_new", "ats@acme.com")));
  expect(result.error).toBeDefined();
  expect(w.row(w.ats.userId).clerkId).toBeUndefined();
  expect(w.seat(w.ats.membershipId).status).toBe("external");
  // And no second row with that email, which would strand the ATS one.
  expect(w.b.tables.users.filter((u) => u.email === "ats@acme.com")).toHaveLength(1);
});

test("updateUser cannot be called from outside (finding 13)", () => {
  expect(users.updateUser?.isPublic).not.toBe(true);
});

test("markProductTourSeen changes only the caller's own row (finding 15)", async () => {
  const w = world();
  await settle(users.markProductTourSeen._handler(w.as(ATTACKER), { userId: w.victim.userId }));
  await settle(users.markProductTourSeen._handler(w.as(null), { userId: w.victim.userId }));
  expect(w.row(w.victim.userId).hasSeenProductTour).toBeUndefined();
});

test("no one reads another person's user row (finding 8)", async () => {
  const w = world();
  for (const identity of [null, ATTACKER]) {
    expect(await settle(users.getUser._handler(w.as(identity), { clerkId: "clerk_victim" }))).not.toMatchObject({ value: expect.anything() });
    const listed = await settle(users.getByIds._handler(w.as(identity), { userIds: [w.victim.userId, w.ats.userId] }));
    expect(listed.value ?? []).toEqual([]);
  }
  expect(users.getUserByEmail?.isPublic).not.toBe(true);
});

test("no one reads an organization's members, or another person's organizations, from outside it (finding 9)", async () => {
  const w = world();
  for (const identity of [null, ATTACKER]) {
    const reads = [
      memberships.getForUser._handler(w.as(identity), { orgId: w.acme, userId: w.victim.userId }),
      memberships.listMembershipsForUser._handler(w.as(identity), { userId: w.victim.userId }),
      memberships.listForOrg._handler(w.as(identity), { orgId: w.acme }),
      memberships.listActiveAndExternalForOrg._handler(w.as(identity), { orgId: w.acme }),
    ];
    for (const read of reads) {
      const result = await settle(read);
      const value = result.value;
      expect(Array.isArray(value) ? value.length : value ?? null).toBeFalsy();
    }
  }
});

// ---------------------------------------------------------------------------
// The Clerk webhook: only Clerk, by its signature, may sync by Clerk id.

const WEBHOOK_SECRET = `whsec_${Buffer.from("identity-takeover-test-secret").toString("base64")}`;

function webhookRoute() {
  const routes = [];
  registerClerkWebhookRoutes({ route: (r) => routes.push(r) });
  return routes.find((r) => r.method === "POST").handler._handler;
}

function clerkEvent(data, { sign = true } = {}) {
  const body = JSON.stringify({ type: "user.created", data });
  const id = "msg_1";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(WEBHOOK_SECRET.slice("whsec_".length), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  const headers = sign ? { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` } : {};
  return new Request("https://example.test/clerk/webhook", { method: "POST", body, headers });
}

const clerkUser = (id, email, status) => ({
  id,
  first_name: "Ada",
  last_name: null,
  image_url: null,
  primary_email_address_id: "idn_1",
  email_addresses: [{ id: "idn_1", email_address: email, verification: { status } }],
});

test("the Clerk webhook refuses everything when its secret is not set", async () => {
  const w = world();
  const saved = process.env.CLERK_WEBHOOK_SECRET;
  delete process.env.CLERK_WEBHOOK_SECRET;
  try {
    const response = await webhookRoute()(w.actingAs(null), clerkEvent(clerkUser("clerk_attacker", "ats@acme.com", "verified"), { sign: false }));
    expect(response.status).toBeGreaterThanOrEqual(400);
  } finally {
    if (saved === undefined) delete process.env.CLERK_WEBHOOK_SECRET;
    else process.env.CLERK_WEBHOOK_SECRET = saved;
  }
  expect(w.row(w.ats.userId).clerkId).toBeUndefined();
  expect(w.seat(w.ats.membershipId).status).toBe("external");
});

test("a signed Clerk webhook links an ATS-synced person by a verified email, and not by an unverified one", async () => {
  const saved = process.env.CLERK_WEBHOOK_SECRET;
  process.env.CLERK_WEBHOOK_SECRET = WEBHOOK_SECRET;
  try {
    const unverified = world();
    expect((await webhookRoute()(unverified.actingAs(null), clerkEvent(clerkUser("clerk_ada", "ats@acme.com", "unverified")))).status).toBe(200);
    expect(unverified.row(unverified.ats.userId).clerkId).toBeUndefined();
    expect(unverified.seat(unverified.ats.membershipId).status).toBe("external");

    const forged = world();
    const tampered = clerkEvent(clerkUser("clerk_ada", "ats@acme.com", "verified"));
    const bad = new Request(tampered.url, { method: "POST", body: await tampered.text(), headers: { ...Object.fromEntries(tampered.headers), "svix-signature": "v1,AAAA" } });
    expect((await webhookRoute()(forged.actingAs(null), bad)).status).toBe(401);
    expect(forged.row(forged.ats.userId).clerkId).toBeUndefined();

    const w = world();
    expect((await webhookRoute()(w.actingAs(null), clerkEvent(clerkUser("clerk_ada", "ats@acme.com", "verified")))).status).toBe(200);
    expect(w.row(w.ats.userId).clerkId).toBe("clerk_ada");
    // Linked, and still to say yes to the seat (member-seats.test.mjs).
    expect(w.seat(w.ats.membershipId).status).toBe("external");
  } finally {
    if (saved === undefined) delete process.env.CLERK_WEBHOOK_SECRET;
    else process.env.CLERK_WEBHOOK_SECRET = saved;
  }
});

// ---------------------------------------------------------------------------
// Sign-in keeps working.

test("a first sign-in makes the person's row from their session", async () => {
  const w = world();
  const newcomer = { subject: "clerk_new", email: "new@gmail.com", emailVerified: true };
  const id = await users.syncUserFromClerk._handler(w.actingAs(newcomer), syncArgs("clerk_new", "new@gmail.com"));
  expect(w.row(id)).toMatchObject({ clerkId: "clerk_new", email: "new@gmail.com", firstName: "Mallory" });
  // A second sync finds the same row.
  expect(await users.syncUserFromClerk._handler(w.actingAs(newcomer), syncArgs("clerk_new", "new@gmail.com"))).toBe(id);
  expect(w.b.tables.users.filter((u) => u.clerkId === "clerk_new")).toHaveLength(1);
});

test("an ATS-synced person signing in with the same verified email is linked, and takes no seat by it", async () => {
  const w = world();
  const ada = { subject: "clerk_ada", email: "ats@acme.com", emailVerified: true };
  const id = await users.syncUserFromClerk._handler(w.actingAs(ada), syncArgs("clerk_ada", "ats@acme.com"));
  expect(id).toBe(w.ats.userId);
  expect(w.row(id).clerkId).toBe("clerk_ada");
  expect(w.seat(w.ats.membershipId).status).toBe("external");
});

test("a returning person syncs their own row, with or without the arguments old clients send", async () => {
  const w = world();
  expect(await users.syncUserFromClerk._handler(w.actingAs(VICTIM), syncArgs("clerk_victim", "victim@acme.com"))).toBe(w.victim.userId);
  expect(await users.syncUserFromClerk._handler(w.actingAs(VICTIM), {})).toBe(w.victim.userId);
  expect(w.seat(w.victim.membershipId).status).toBe("active");
});

test("a sync that brings nothing new writes nothing, so several at once do not conflict", async () => {
  const w = world();
  const sync = (more = {}) => users.syncUserFromClerk._handler(w.actingAs(VICTIM), { ...syncArgs("clerk_victim", "victim@acme.com"), ...more });
  await sync();
  w.row(w.victim.userId).syncedAt = 1;
  await sync();
  expect(w.row(w.victim.userId).syncedAt).toBe(1);
  await sync({ firstName: "Another" });
  expect(w.row(w.victim.userId)).toMatchObject({ firstName: "Another", email: "victim@acme.com" });
  expect(w.row(w.victim.userId).syncedAt).toBeGreaterThan(1);
});

test("the shipped iPhone app's and web app's arguments are still accepted", () => {
  const fields = (fn) => Object.keys(JSON.parse(fn.exportArgs()).value);
  expect(fields(users.syncUserFromClerk)).toEqual(expect.arrayContaining(["clerkId", "email", "firstName", "lastName", "imageUrl"]));
  expect(fields(users.getUser)).toEqual(["clerkId"]);
  expect(fields(users.markProductTourSeen)).toEqual(["userId"]);
});

test("a person reads their own row and their own organizations", async () => {
  const w = world();
  expect((await users.getUser._handler(w.as(VICTIM), { clerkId: "clerk_victim" }))._id).toBe(w.victim.userId);
  expect((await memberships.getForUser._handler(w.as(VICTIM), { orgId: w.acme, userId: w.victim.userId }))._id).toBe(w.victim.membershipId);
  expect((await memberships.listMembershipsForUser._handler(w.as(VICTIM), { userId: w.victim.userId })).map((m) => m._id)).toEqual([w.victim.membershipId]);
});

test("members of an organization see its member list and their colleagues' names, and nothing more", async () => {
  const w = world();
  // The lists' check of an ATS seat (a .filter) is beyond the in-memory
  // database, so they are read with the ATS person's seat set aside.
  const atsSeat = w.seat(w.ats.membershipId);
  atsSeat.orgId = w.evil;
  expect((await memberships.listForOrg._handler(w.as(COLLEAGUE), { orgId: w.acme })).map((m) => m.userId)).toEqual([w.victim.userId, w.colleague.userId]);
  expect(await memberships.listActiveAndExternalForOrg._handler(w.as(COLLEAGUE), { orgId: w.acme })).toHaveLength(2);
  atsSeat.orgId = w.acme;
  const people = await users.getByIds._handler(w.as(COLLEAGUE), { userIds: [w.victim.userId, w.ats.userId, w.attacker.userId] });
  expect(people.map((p) => p._id)).toEqual([w.victim.userId, w.ats.userId]);
  for (const p of people) expect(Object.keys(p).sort()).toEqual(["_id", "email", "firstName", "imageUrl", "lastName"]);
  expect(people[0]).toMatchObject({ firstName: "Vic", email: "victim@acme.com" });
});

test("markProductTourSeen marks the caller's own row", async () => {
  const w = world();
  await users.markProductTourSeen._handler(w.as(VICTIM), {});
  expect(w.row(w.victim.userId).hasSeenProductTour).toBe(true);
  expect(w.row(w.colleague.userId).hasSeenProductTour).toBeUndefined();
});

test("the webhook logs nothing of the person it is about, nor a body it cannot read", async () => {
  const saved = process.env.CLERK_WEBHOOK_SECRET, real = { log: console.log, error: console.error }, said = [];
  process.env.CLERK_WEBHOOK_SECRET = WEBHOOK_SECRET;
  console.log = console.error = (...line) => said.push(line.map(String).join(" "));
  try {
    const w = world();
    await webhookRoute()(w.actingAs(null), clerkEvent(clerkUser("clerk_new", "private@gmail.com", "verified")));
    const body = '{"type":"user.created","data":{"email":"private@gmail.com"';
    const key = Buffer.from(WEBHOOK_SECRET.slice("whsec_".length), "base64");
    const signature = createHmac("sha256", key).update(`msg_1.1.${body}`).digest("base64");
    const broken = new Request("https://example.test/clerk/webhook", { method: "POST", body, headers: { "svix-id": "msg_1", "svix-timestamp": "1", "svix-signature": `v1,${signature}` } });
    await webhookRoute()(w.actingAs(null), broken);
  } finally {
    Object.assign(console, real);
    if (saved === undefined) delete process.env.CLERK_WEBHOOK_SECRET;
    else process.env.CLERK_WEBHOOK_SECRET = saved;
  }
  expect(said.join("\n")).not.toContain("private@");
});
