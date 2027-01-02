import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import bcrypt from "../apps/web/node_modules/bcryptjs/index.js";
import { MARK, ORG, SERVER, VARIANTS, argumentsFor, callsOn, marksIn, publicFunctions } from "./two-members-world.mjs";
import { backend } from "./events-reads-db.mjs";

// Several people on one server. Every public function there is, found in the
// code, is called with what is Alice's: by Bob, a member beside her, by Carol,
// who was removed and whose token still holds, and by nobody. What Alice has
// is never shown or changed. A function added later is asked the same without
// a line here; one that shares on purpose is named below, with why.

/** What members share, and so read of each other. */
const SHARED = {
  "ai/benchmarks:list": "the catalogue of models",
  "ai/models:list": "the catalogue of models",
  "ai/models:access": "which models the server allows",
  "ai/publicModels:list": "the catalogue of models",
  "core/users/main:getByIds": "the names of people here",
  "lib/ai/settings:getEffectiveModelConfig": "which model does each task, and which the server allows",
  "mates/directory:people": "the names of people here",
  "mates/index:modelOptions": "which models the server allows",
  "microApps/apps:list": "every app of the server, by name and address; its maker and admins manage it",
  "microApps/playbooks:list": "the playbooks of the server",
  "skills:library": "the skills of the server",
};
/** Answered without anybody being signed in: what is said is nobody's. */
const PUBLIC = ["ai/benchmarks:list", "ai/models:list", "ai/publicModels:list"];

/** Asked by nobody of Alice's that can be reached here, and what stops Alice herself: read by hand instead. */
const NOT_REACHED = [
  // Closed on an own server (editionData.ts onOwnServer), or not part of this edition.
  "billing/phoneCharges:askAdminForCard", "billing/phoneCharges:cardSetupSession", "billing/phoneCharges:confirmCardSetup",
  "communication/emails/invites:acceptWithAuth", "communication/emails/invites:create", "communication/emails/invites:issueLink", "communication/emails/invites:join", "communication/emails/invites:resend",
  "core/organizations/main:createOrganization", "core/organizations/main:removeOrganization",
  "core/users/memberships:remove", "core/users/memberships:toggleDisabled", "core/users/memberships:updateRole",
  // Refused to Bob before anything of Alice's is looked at, or only ever about whoever asks.
  "ai/models:setEnabled", "lib/ai/settings:setOverride", "mates/avatars:again", "mates/avatars:choose", "mates/avatars:redraft", "mates/avatars:start",
  "mates/board:create", "mates/board:start", "mates/channels:create", "mates/channels:destroy", "mates/channels:invite", "mates/channels:leave", "mates/channels:remove", "mates/channels:update",
  "mates/greeting:forHome", "mates/index:createFromPlaybook", "mates/links:add", "mates/links:prepare", "mates/links:publish", "mates/mac:openBuilder", "mates/phoneActions:approve", "mates/phoneActions:request", "mates/phoneActions:search",
  "mates/pluginConnections:completeOAuth", "mates/pluginConnections:setMate", "mates/plugins:add", "mates/quickStart:route", "mates/requests:answerAsOwner",
  "mates/voice:open", "mates/voice:openForApp", "mates/voice:openForMac",
  "microApps/access:issueHandoff", "microApps/apps:resume", "microApps/github:accounts", "microApps/github:connect", "microApps/jobs:runNow", "microApps/liveLogs:forManager", "microApps/localWork:save",
  "microApps/playbooks:save", "microApps/playbooks:start", "microApps/releases:release", "microApps/releases:rollback", "microApps/secrets:allowSecret", "microApps/secrets:revealSecret", "microApps/secrets:setSecret",
  "skills:createSkill", "skills:setSkillEnabled", "skills:updateSkill",
];
/** The server's own people and sign-in, each with tests of its own. */
const TEAM = /^team\//;

const functions = await publicFunctions();
const forServers = ([, { args }]) => Boolean(args.value?.secret);
const variants = Array.from({ length: VARIANTS }, (_, variant) => variant);
const idsOf = (person, value) => new RegExp(`"(?!users:)[A-Za-z_]+:${person}\\d"`).test(JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? String(v) : v)) ?? "");
const changed = (writes, person) => writes.filter(({ id }) => id?.split(":")[1]?.startsWith(person)).map(({ op, id }) => `${op} ${id}`);

const kept = { env: { ...process.env }, fetch: globalThis.fetch, log: console.log, warn: console.warn, error: console.error };
let call, hashes;
beforeAll(() => {
  // An API key is hashed with 2^12 rounds; one of 2^4 is made in its place.
  const { hash } = bcrypt;
  hashes = spyOn(bcrypt, "hash").mockImplementation((key, rounds) => {
    expect(rounds).toBe(12);
    return hash(key, 4);
  });
  Object.assign(process.env, SERVER);
  // The functions say what they refuse; here that is thousands of lines.
  console.log = console.warn = console.error = () => {};
  call = callsOn();
});
afterAll(() => {
  for (const name of Object.keys(SERVER)) if (kept.env[name] === undefined) delete process.env[name];
  else process.env[name] = kept.env[name];
  Object.assign(console, { log: kept.log, warn: kept.warn, error: kept.error });
  globalThis.fetch = kept.fetch;
  hashes.mockRestore();
});

/** Everything `caller` gets at of `other`'s, function by function. */
async function tried(caller, other, { of = functions, seat = true } = {}) {
  const found = {};
  for (const [name, fn] of of) {
    for (const variant of variants) {
      for (const args of argumentsFor(fn.args, { caller: caller ?? other, other, variant })) {
        const { answer, writes, sent, scheduled } = await call(fn, args, caller, { seat });
        const got = [
          ...(marksIn([answer, sent]).includes(other) ? ["reads"] : []),
          ...(idsOf(other, answer) ? ["names rows"] : []),
          ...changed(writes, other),
          ...(idsOf(other, scheduled.map(({ args }) => args)) ? ["starts work"] : []),
        ];
        if (got.length) (found[name] ??= new Set()).add(got.join(", "));
      }
    }
  }
  return Object.fromEntries(Object.entries(found).map(([name, got]) => [name, [...got].slice(0, 3)]));
}
const without = (found, names) => Object.fromEntries(Object.entries(found).filter(([name]) => !names.includes(name)));

describe("two members", () => {
  test("a member reads and changes nothing of another's", async () => {
    const found = await tried("bob", "alice");
    expect(without(found, Object.keys(SHARED))).toEqual({});
    // Nothing is excused that no longer needs it.
    expect(Object.keys(SHARED).filter((name) => !found[name])).toEqual([]);
    // Shared to read is not shared to change.
    expect(Object.entries(found).filter(([, got]) => got.some((what) => /patch|delete|starts/.test(what)))).toEqual([]);
  }, 120_000);

  test("somebody signed out reads and changes nothing", async () => {
    expect(without(await tried(null, "alice"), PUBLIC)).toEqual({});
  }, 120_000);

  test("somebody removed gets at nobody's, with a token that still holds", async () => {
    expect(without(await tried("carol", "alice"), PUBLIC)).toEqual({});
  }, 120_000);

  test("and at nothing of their own either once their row lost its sign-in, which removing does", async () => {
    // Until the token runs out, within the hour: the email it says itself, and files they uploaded, which go by the token.
    const left = ["core/auth/queries:getUserAccessStatus", "core/storage/main:deleteFile", "core/storage/main:getStorageUrl", "core/storage/main:storeFileMetadata"];
    expect(without(await tried("carol", "carol", { seat: false }), [...PUBLIC, ...left])).toEqual({});
  }, 120_000);

  test("what a server calls with its secret is refused without it", async () => {
    const answered = [];
    for (const [name, fn] of [...functions].filter(forServers)) {
      for (const args of argumentsFor(fn.args, { caller: "bob", other: "alice", variant: 0 })) {
        const { error, writes } = await call(fn, args, "bob");
        if (error?.data !== "Invalid server secret" && !(TEAM.test(name) && error?.message === "Not built yet")) answered.push(name);
        expect(writes).toEqual([]);
      }
    }
    expect(answered).toEqual([]);
  });

  test("each function answers whoever may ask, so that a refusal above means something", async () => {
    const never = [];
    for (const [name, fn] of [...functions].filter((entry) => !forServers(entry) && !TEAM.test(entry[0]))) {
      let answers = false;
      for (const variant of variants) {
        for (const caller of ["alice", "boss"]) {
          for (const args of argumentsFor(fn.args, { caller, other: "alice", variant }).slice(0, 2)) answers ||= !(await call(fn, args, caller)).error;
        }
      }
      if (!answers) never.push(name);
    }
    expect(never.sort()).toEqual([...NOT_REACHED].sort());
  }, 120_000);
});

describe("one organization", () => {
  const world = () => {
    const b = backend({ organizations: [{ _id: ORG, name: "The server" }], serverSettings: [{ organizationId: ORG, way: "password" }] });
    const person = (subject, role, status = "active") => {
      const userId = b.add("users", { clerkId: subject, email: `${MARK(subject)}@example.com` })._id;
      b.add("memberships", { orgId: ORG, userId, role, status });
      return userId;
    };
    const ids = { boss: person("boss", "owner"), alice: person("alice", "member"), carol: person("carol", "member", "disabled") };
    const as = (subject, email = `${MARK(subject)}@example.com`) => ({ ...b.execution(), auth: { getUserIdentity: async () => ({ subject, email, emailVerified: true }) } });
    return { b, ids, as };
  };

  test("nobody makes another: not a member, nor somebody removed, who would be back in by it", async () => {
    const { createOrganization, ensureOwnOrganization } = await import("../apps/web/convex/core/organizations/main.ts");
    const { b, as } = world();
    await expect(ensureOwnOrganization._handler(as("carol"), {})).rejects.toThrow("not on this server any more");
    expect(await ensureOwnOrganization._handler(as("alice"), {})).toBe(ORG);
    await expect(createOrganization._handler(as("boss"), { name: "Another" })).rejects.toThrow("one organization");
    expect(b.tables.organizations).toHaveLength(1);
  });

  test("not even its owner deletes it", async () => {
    const { removeOrganization, canDeleteOrganization } = await import("../apps/web/convex/core/organizations/main.ts");
    const { b, as } = world();
    await expect(removeOrganization._handler(as("boss"), { id: ORG })).rejects.toThrow("one organization");
    expect(await canDeleteOrganization._handler(as("boss"), { id: ORG })).toBe(false);
    expect(b.tables.memberships).toHaveLength(3);
  });

  test("people come and go in one place, which also ends their sessions", async () => {
    const memberships = await import("../apps/web/convex/core/users/memberships.ts");
    const invites = await import("../apps/web/convex/communication/emails/invites.ts");
    const { b, ids, as } = world();
    const seat = { orgId: ORG, userId: ids.alice };
    for (const [fn, args] of [
      [memberships.remove, seat],
      [memberships.toggleDisabled, seat],
      [memberships.updateRole, { ...seat, role: "owner" }],
      [invites.create, { orgId: ORG, email: "new@example.com", role: "admin", invitedByUserId: ids.boss }],
    ]) {
      await expect(fn._handler(as("boss"), args)).rejects.toThrow("under Members");
    }
    expect(b.tables.memberships.map(({ role, status }) => `${role} ${status}`)).toEqual(["owner active", "member active", "member disabled"]);
    expect(b.tables.invites ?? []).toEqual([]);
  });

  test("a token whose account is gone makes no new row, and takes over nobody's by email", async () => {
    const { syncSignedInUser } = await import("../apps/web/convex/core/users/main.ts");
    const { b, ids, as } = world();
    await expect(syncSignedInUser._handler(as("gone", `${MARK("alice")}@example.com`), {})).rejects.toThrow("Sign in again");
    expect(b.tables.users).toHaveLength(3);
    // Somebody removed stays removed when they are seen again.
    await syncSignedInUser._handler(as("carol"), {});
    expect(b.tables.memberships.find(({ userId }) => userId === ids.carol).status).toBe("disabled");
  });
});
