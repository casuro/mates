import { expect, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import * as invites from "../apps/web/convex/communication/emails/invites.ts";
import * as memberships from "../apps/web/convex/core/users/memberships.ts";
import * as users from "../apps/web/convex/core/users/main.ts";
import { backend } from "./events-reads-db.mjs";

// Who gets a seat in an organization, who may change one, and what a link
// that was sent out is still good for afterwards.

/** Acme: its owner, two admins and a member; and Nia, who has an account and no seat. */
function world() {
  const b = backend({ organizations: [{ name: "Acme", memberCount: 4 }] });
  const acme = b.tables.organizations[0]._id;
  const ids = {};
  const person = (name, role) => {
    ids[name] = b.add("users", { clerkId: `clerk_${name}`, email: `${name}@acme.com`, syncedAt: 1 })._id;
    if (role) b.add("memberships", { orgId: acme, userId: ids[name], role, status: "active", createdAt: 1 });
  };
  person("olive", "owner");
  person("ada", "admin");
  person("ben", "admin");
  person("max", "member");
  person("nia");
  const as = (name, email = `${name}@acme.com`, emailVerified = true) => {
    const auth = { getUserIdentity: async () => ({ subject: `clerk_${name}`, email, emailVerified }) };
    const run = async (fn, args) => {
      const [path, export_] = getFunctionName(fn).split(":");
      return await (await import(`../apps/web/convex/${path}.ts`))[export_]._handler({ ...b.execution(), auth }, args);
    };
    return { ...b.execution(), auth, runQuery: run, runMutation: run };
  };
  const seat = (name) => b.tables.memberships.find((m) => m.userId === ids[name]);
  const invite = async (by, name, role) => {
    await invites.create._handler(as(by), { orgId: acme, email: `${name}@acme.com`, role, invitedByUserId: ids[by] });
    return b.tables.invites.at(-1).token;
  };
  return {
    b, acme, ids, as, seat, invite,
    open: (name, token) => invites.acceptWithAuth._handler(as(name), { token }),
    signIn: (name) => users.syncUserFromClerk._handler(as(name), {}),
    remove: (by, name) => memberships.remove._handler(as(by), { orgId: acme, userId: ids[name] }),
    toggle: (by, name) => memberships.toggleDisabled._handler(as(by), { orgId: acme, userId: ids[name] }),
    setRole: (by, name, role) => memberships.updateRole._handler(as(by), { orgId: acme, userId: ids[name], role }),
    openInvites: () => b.tables.invites.filter((i) => i.status === "open"),
  };
}

const settle = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));

test("somebody removed does not come back by the invitation they came with", async () => {
  const w = world();
  const token = await w.invite("olive", "nia", "admin");
  await w.signIn("nia");
  await w.remove("olive", "nia");
  expect(w.openInvites()).toEqual([]);
  await settle(w.open("nia", token));
  expect(w.seat("nia")).toBeUndefined();
});

test("nor by one that was never opened, or that a seat of before this rule left open", async () => {
  const w = world();
  const token = await w.invite("olive", "nia", "admin");
  w.seat("nia").status = "active";
  await w.remove("olive", "nia");
  expect((await settle(w.open("nia", token))).error).toBeDefined();
  expect(w.seat("nia")).toBeUndefined();
});

test("somebody disabled stays so, whatever link they hold", async () => {
  const w = world();
  const token = await w.invite("olive", "nia", "admin");
  w.seat("nia").status = "active";
  await w.toggle("olive", "nia");
  expect(w.openInvites()).toEqual([]);
  // Even a link that is open for some other reason.
  w.b.tables.invites[0].status = "open";
  expect((await settle(w.open("nia", token))).error).toBeDefined();
  expect(w.seat("nia").status).toBe("disabled");
});

test("an open link gives an active member no other role than they have", async () => {
  const w = world();
  const token = await w.invite("olive", "nia", "admin");
  Object.assign(w.seat("nia"), { status: "active", role: "member" });
  await w.open("nia", token);
  expect(w.seat("nia")).toMatchObject({ status: "active", role: "member" });
  expect(w.openInvites()).toEqual([]);
});

test("the role of somebody invited is the one the link gives", async () => {
  const w = world();
  const token = await w.invite("olive", "nia", "admin");
  await w.setRole("olive", "nia", "member");
  await w.open("nia", token);
  expect(w.seat("nia")).toMatchObject({ status: "active", role: "member" });
});

test("what an admin invited goes with their seat, and with their role", async () => {
  for (const end of [(w) => w.remove("olive", "ada"), (w) => w.toggle("olive", "ada"), (w) => w.setRole("olive", "ada", "member")]) {
    const w = world();
    const token = await w.invite("ada", "nia", "admin");
    await end(w);
    expect(w.openInvites()).toEqual([]);
    expect((await settle(w.open("nia", token))).error).toBeDefined();
    expect(w.seat("nia")).toBeUndefined();
  }
});

test("what the other admins invited stays", async () => {
  const w = world();
  const token = await w.invite("ben", "nia", "member");
  await w.remove("olive", "ada");
  await w.open("nia", token);
  expect(w.seat("nia")).toMatchObject({ status: "active", role: "member" });
});

test("an admin makes nobody an owner, themself included, and does nothing to one", async () => {
  const w = world();
  for (const attempt of [
    () => w.setRole("ada", "ada", "owner"),
    () => w.setRole("ada", "ben", "owner"),
    () => w.setRole("ada", "olive", "member"),
    () => w.toggle("ada", "olive"),
    () => w.remove("ada", "olive"),
  ]) await expect(attempt()).rejects.toThrow("Only an owner");
  expect([w.seat("ada"), w.seat("ben"), w.seat("olive")].map(({ role, status }) => `${role} ${status}`)).toEqual(["admin active", "admin active", "owner active"]);
  // What is an admin's to do still works.
  await w.setRole("ada", "ben", "member");
  await w.remove("ada", "max");
  expect(w.seat("ben").role).toBe("member");
  expect(w.seat("max")).toBeUndefined();
});

test("an owner makes and unmakes owners, and the last one stays", async () => {
  const w = world();
  for (const attempt of [() => w.setRole("olive", "olive", "admin"), () => w.toggle("olive", "olive"), () => w.remove("olive", "olive")]) {
    await expect(attempt()).rejects.toThrow("needs an owner");
  }
  await w.setRole("olive", "ada", "owner");
  await w.toggle("olive", "ada");
  // One who is switched off does not count.
  await expect(w.remove("olive", "olive")).rejects.toThrow("needs an owner");
  await w.toggle("olive", "ada");
  await w.setRole("ada", "olive", "member");
  expect([w.seat("ada").role, w.seat("olive").role]).toEqual(["owner", "member"]);
});

test("nobody is an owner before they have joined, and an admin's invitation does not unmake one", async () => {
  const w = world();
  await w.invite("olive", "nia", "admin");
  await expect(w.setRole("olive", "nia", "owner")).rejects.toThrow("not joined yet");
  await w.setRole("olive", "ben", "owner");
  await w.toggle("olive", "ben");
  await expect(w.invite("ada", "ben", "member")).rejects.toThrow("Only an owner");
  expect(w.seat("ben")).toMatchObject({ role: "owner", status: "disabled" });
});

test("signing in takes no seat: the person says so themself, by the link or in the app", async () => {
  const w = world();
  await w.invite("olive", "nia", "admin");
  await w.signIn("nia");
  expect(w.seat("nia").status).toBe("invited");
  expect(await invites.mine._handler(w.as("nia"), {})).toEqual([{ orgId: w.acme, organization: "Acme" }]);
  await invites.join._handler(w.as("nia"), { orgId: w.acme });
  expect(w.seat("nia")).toMatchObject({ status: "active", role: "admin" });
  expect(w.openInvites()).toEqual([]);
  expect(await invites.mine._handler(w.as("nia"), {})).toEqual([]);
  expect(w.b.tables.organizations[0].memberCount).toBe(5);
});

test("only the person the invitation was sent to joins by it, by an address they are known to have", async () => {
  const w = world();
  await w.invite("olive", "nia", "admin");
  for (const as of [w.as("max"), w.as("nia", "other@acme.com"), w.as("nia", "nia@acme.com", false)]) {
    expect(await invites.mine._handler(as, {})).toEqual([]);
    await expect(invites.join._handler(as, { orgId: w.acme })).rejects.toThrow("no longer open");
  }
  w.b.tables.invites[0].expiresAt = 1;
  await expect(invites.join._handler(w.as("nia"), { orgId: w.acme })).rejects.toThrow("no longer open");
  expect(w.seat("nia").status).toBe("invited");
});

test("an admin cannot switch on somebody who never joined, nor seat them any other way", async () => {
  const w = world();
  await w.invite("ada", "nia", "admin");
  await expect(w.toggle("ada", "nia")).rejects.toThrow("not joined yet");
  expect(w.seat("nia").status).toBe("invited");
  expect(memberships.addByUserId).toBeUndefined();
});

test("a seat an old integration made waits for its person too", async () => {
  const w = world();
  w.b.add("memberships", { orgId: w.acme, userId: w.ids.nia, role: "member", status: "external", createdAt: 1 });
  await w.signIn("nia");
  expect(w.seat("nia").status).toBe("external");
  await expect(w.toggle("ada", "nia")).rejects.toThrow("not joined yet");
  expect(await invites.mine._handler(w.as("nia"), {})).toEqual([{ orgId: w.acme, organization: "Acme" }]);
  await invites.join._handler(w.as("nia"), { orgId: w.acme });
  expect(w.seat("nia").status).toBe("active");
});

test("an invitation's token is in no log line, whether it opens or not, and comes from the system's own randomness", async () => {
  const said = [];
  const real = Object.fromEntries(["log", "info", "warn", "error"].map((level) => [level, console[level]]));
  const guess = Math.random;
  Math.random = () => 0.5;
  for (const level of Object.keys(real)) console[level] = (...line) => said.push(JSON.stringify(line));
  let token, other;
  try {
    const w = world();
    token = await w.invite("olive", "nia", "admin");
    other = await w.invite("olive", "lee", "member");
    await settle(w.open("max", token));
    await w.open("nia", token);
    await settle(w.open("nia", other));
    await settle(w.open("nia", "made-up-token-0000"));
  } finally {
    Object.assign(console, real);
    Math.random = guess;
  }
  expect(other).not.toBe(token);
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  for (const secret of [token, other, "made-up-token-0000", "nia@acme.com"]) expect(said.join("\n")).not.toContain(secret.slice(0, 8));
});
