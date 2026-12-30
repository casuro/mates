import { afterEach, beforeEach, expect, test } from "bun:test";
import { deleteByClerkId, deleteMine } from "../apps/web/convex/core/users/deletion.ts";
import { syncClerkUser } from "../apps/web/convex/core/users/main.ts";
import { forget } from "../apps/web/convex/mates/leaving.ts";
import { backend } from "./events-reads-db.mjs";

// What an account leaves outside the database when it is deleted
// (apps/web/convex/mates/leaving.ts, forget): its chats and computers on the
// agent server, and the files it had in storage.

const NAMES = ["FLUE_MATE_URL", "FLUE_MATE_TOKEN", "MICRO_APPS_PROVIDERS"];
let saved, realFetch, realError, said, asked, answers, files, world, ids;
beforeEach(() => {
  saved = NAMES.map((name) => process.env[name]);
  [realFetch, realError] = [globalThis.fetch, console.error];
  Object.assign(process.env, { FLUE_MATE_URL: "http://agents.test", FLUE_MATE_TOKEN: "word", MICRO_APPS_PROVIDERS: "fake" });
  [said, asked, answers, files] = [[], [], {}, []];
  console.error = (text) => said.push(text);
  globalThis.fetch = async (url, init) => {
    const path = decodeURIComponent(url.replace("http://agents.test", ""));
    asked.push({ path, body: init.body && JSON.parse(init.body), auth: init.headers.Authorization });
    const status = answers[path] ?? 200;
    if (status === "down") throw new TypeError("fetch failed");
    return new Response("{}", { status });
  };
  world = backend({}, { identity: { subject: "clerk-pat" }, storage: { delete: async (id) => void files.push(id) } });
  const { add } = world;
  const pat = add("users", { clerkId: "clerk-pat", email: "pat@acme.com" })._id;
  const sam = add("users", { clerkId: "clerk-sam", email: "sam@acme.com" })._id;
  const alone = add("organizations", { name: "Pat", memberCount: 1 })._id;
  const team = add("organizations", { name: "Acme", memberCount: 2 })._id;
  add("memberships", { orgId: alone, userId: pat, role: "owner", status: "active" });
  add("memberships", { orgId: team, userId: pat, role: "member", status: "active" });
  add("memberships", { orgId: team, userId: sam, role: "owner", status: "active" });
  const has = (organizationId, ownerId, sandboxId) => {
    const mate = add("mates", { organizationId, ownerId, name: "Pip" })._id;
    const app = add("microApps", { organizationId, createdBy: ownerId, name: "App", status: "live", cover: { storageId: `_storage:cover-${sandboxId}`, url: "u" } })._id;
    const session = add("microAppSessions", { appId: app, organizationId, createdBy: ownerId, stage: "ready" })._id;
    add("mateWorkspaces", { organizationId, userId: ownerId, sandboxId, status: "running", updatedAt: 1 });
    add("mateProfiles", { workspaceKey: `${organizationId}:${ownerId}`, display: 1, storageId: `_storage:profile-${sandboxId}` });
    add("mateSiteLeases", { workspaceKey: `${organizationId}:${ownerId}`, domain: "bank.test", mateId: mate, expiresAt: 1 });
    return { mate, app, session, key: `${organizationId}:${ownerId}` };
  };
  ids = { pat, sam, alone, team, home: has(alone, pat, "home"), work: has(team, pat, "work"), sams: has(team, sam, "sams") };
  ids.own = add("mateChannels", { organizationId: alone, name: "own", type: "public" })._id;
  ids.room = add("mateChannels", { organizationId: team, name: "room", type: "public" })._id;
});
afterEach(() => {
  [globalThis.fetch, console.error] = [realFetch, realError];
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
});

const FORGET = "mates/leaving:forget";
const plans = () => world.scheduled.filter((job) => job.name === FORGET);
const run = (args) => forget._handler(world.action, args);
const talk = (agent, id) => ({ agent, id });
const chatsAsked = () => asked.filter(({ path }) => path === "/jobs/chats-delete").flatMap(({ body }) => body.chats);
const inRoom = (channel, mate) => talk("mate", `ch:${channel}:ag:${mate}`);
/** Every scheduled mutation the deletion counts on. */
async function rest() {
  const jobs = world.scheduled.splice(0);
  world.scheduled.push(...jobs.filter((job) => ["mates/mateProfiles:drop", "mates/phone:dropCalls", "core/users/deletion:purgeStep"].includes(job.name)));
  await world.drain(["mates/mateProfiles:drop", "mates/phone:dropCalls", "core/users/deletion:purgeStep"]);
  return jobs;
}

test("an account and a person's part of a team: their chats, then their computers; what is others' stays", async () => {
  await deleteMine._handler(world.execution(), {});
  const jobs = (await rest()).filter((job) => job.name === FORGET);
  // Each twice: now, and once more later.
  expect(jobs).toHaveLength(4);
  expect(jobs[1]).toEqual(jobs[0]);
  // The rows are gone by now: the list does not need them.
  expect(world.tables.mates.map(({ _id }) => _id)).toEqual([ids.sams.mate]);

  await run(jobs[0].args);
  expect(asked).toEqual([
    { path: "/jobs/chats-delete", body: { chats: [talk("mate", ids.home.mate), inRoom(ids.own, ids.home.mate), talk("micro-app-builder", ids.home.session)] }, auth: "Bearer word" },
    { path: "/jobs/mate-computer-delete", body: { key: ids.home.key, sandboxId: "home" }, auth: "Bearer word" },
  ]);
  asked.length = 0;
  await run(jobs[2].args);
  // The app is the team's, its builder's chat too: only the turn is stopped.
  expect(asked.map(({ path }) => path)).toEqual([`/agents/micro-app-builder/${ids.work.session}/abort`, "/jobs/chats-delete", "/jobs/mate-computer-delete"]);
  expect(chatsAsked()).toEqual([talk("mate", ids.work.mate), inRoom(ids.room, ids.work.mate)]);
  expect(asked.at(-1).body).toEqual({ key: ids.work.key, sandboxId: "work" });
  expect(JSON.stringify([jobs, asked])).not.toContain(ids.sams.mate);
  expect(JSON.stringify([jobs, asked])).not.toContain(ids.sams.key);
  expect([plans(), said]).toEqual([[], []]);
});

test("saved browser profiles and covers leave storage, and only theirs", async () => {
  await deleteMine._handler(world.execution(), {});
  const jobs = await rest();
  expect(files.sort()).toEqual(["_storage:cover-home", "_storage:profile-home", "_storage:profile-work"]);
  for (const table of ["mateProfiles", "mateSiteLeases"]) expect(world.tables[table].map((row) => row.workspaceKey)).toEqual([ids.sams.key]);
  // One the computer saved before it was deleted goes with it.
  world.add("mateProfiles", { workspaceKey: ids.home.key, display: 2, storageId: "_storage:late" });
  await run(jobs.find((job) => job.name === FORGET).args);
  expect(files).toContain("_storage:late");
  expect(world.tables.mateProfiles).toHaveLength(1);
});

test("the phone calls of their mates go, however many; others' stay", async () => {
  const call = (mateId, i) => world.add("matePhoneCalls", { mateId, startedAt: i, transcript: [{ speaker: "caller", text: "Hello", at: i }] });
  for (let i = 0; i < 45; i++) call(ids.home.mate, i);
  call(ids.work.mate, 1);
  call(ids.sams.mate, 1);
  await deleteMine._handler(world.execution(), {});
  await rest();
  expect(world.tables.matePhoneCalls.map((row) => row.mateId)).toEqual([ids.sams.mate]);
});

test("a playbook only the account could use goes with it; a public one stays", async () => {
  const own = { organizationId: ids.alone, published: true, slug: "a", repoKey: "code/a", cover: { storageId: "_storage:a", url: "u" }, sourceAppId: ids.home.app };
  world.add("microAppPlaybooks", { ...own, visibility: "organization" });
  const other = world.add("microApps", { organizationId: ids.alone, createdBy: ids.pat, name: "Other", status: "deleted" })._id;
  world.add("microAppPlaybooks", { ...own, visibility: "public", slug: "b", repoKey: "code/b", cover: { storageId: "_storage:b", url: "u" }, sourceAppId: other });
  world.add("microAppPlaybooks", { ...own, organizationId: ids.team, visibility: "organization", slug: "c", repoKey: "code/c", sourceAppId: ids.work.app });
  await deleteMine._handler(world.execution(), {});
  expect(world.tables.microAppPlaybooks.map(({ slug }) => slug)).toEqual(["b", "c"]);
  expect(files).toContain("_storage:a");
  expect(files).not.toContain("_storage:b");
  const { args } = world.scheduled.find((job) => job.name === "microApps/playbooks:dropCode");
  expect(args.keys).toEqual(["code/a"]);
  const { dropCode } = await import("../apps/web/convex/microApps/playbooks.ts");
  const { providersFromEnv } = await import("../apps/web/convex/microApps/providers/index.ts");
  const store = providersFromEnv().files;
  const real = store.deletePlatformObject;
  const gone = [];
  let down = true;
  store.deletePlatformObject = async ({ key }) => { if (down) throw new Error("down"); gone.push(key); };
  try {
    world.scheduled.length = 0;
    await dropCode._handler(world.action, args);
    expect(world.scheduled).toEqual([{ name: "microApps/playbooks:dropCode", args: { keys: ["code/a"], attempt: 1 } }]);
    down = false;
    await dropCode._handler(world.action, world.scheduled.pop().args);
    expect([gone, world.scheduled]).toEqual([["code/a"], []]);
  } finally {
    store.deletePlatformObject = real;
  }
});

test("a server that fails, is down, or is from before the job is asked again, its turns stopped meanwhile", async () => {
  await deleteMine._handler(world.execution(), {});
  const { args } = plans()[0];
  for (const status of [404, 409, 502, "down"]) {
    [asked.length, world.scheduled.length, said.length] = [0, 0, 0];
    answers = { "/jobs/chats-delete": status };
    await run(args);
    expect(asked.map(({ path }) => path)).toEqual([
      "/jobs/chats-delete",
      ...[["mate", ids.home.mate], ["mate", `ch:${ids.own}:ag:${ids.home.mate}`], ["micro-app-builder", ids.home.session]].map(([agent, id]) => `/agents/${agent}/${id}/abort`),
      "/jobs/mate-computer-delete",
    ]);
    // All of it again, the computer too: a turn that went on may have started another.
    expect(plans()).toEqual([{ name: FORGET, args: { ...args, attempt: 1 } }]);
    expect(said).toHaveLength(1);
  }
  answers = {};
  const again = plans()[0].args;
  world.scheduled.length = 0;
  await run(again);
  expect(plans()).toEqual([]);

  answers = { "/jobs/mate-computer-delete": 502 };
  said.length = 0;
  await run({ ...args, attempt: 7 });
  expect(plans()).toEqual([]);
  expect(said[0]).toStartWith("ALERT");
});

test("an account with very many chats is done in runs and requests that stay small", async () => {
  for (let i = 0; i < 150; i++) world.add("mateChannels", { organizationId: ids.alone, name: `c${i}`, type: "public" });
  for (let i = 0; i < 3; i++) world.add("mates", { organizationId: ids.alone, ownerId: ids.pat, name: `M${i}` });
  await deleteMine._handler(world.execution(), {});
  const jobs = plans().filter(({ args }) => !args.userId);
  for (const { args } of jobs) expect(args.chats.length).toBeLessThanOrEqual(200);
  for (const { args } of jobs) await run(args);
  for (const { path, body } of asked) if (path === "/jobs/chats-delete") expect(body.chats.length).toBeLessThanOrEqual(50);
  expect(new Set(chatsAsked().map(({ id }) => id)).size).toBe(4 * 152 + 1);
  // Whichever run ends last has deleted the computer after its chats.
  expect(asked.at(-1).path).toBe("/jobs/mate-computer-delete");
});

test("a login deleted in Clerk does the same, and signing up again starts with nothing of the old", async () => {
  await deleteByClerkId._handler(world.execution(), { clerkId: "clerk-pat" });
  expect(plans()).toHaveLength(4);
  const again = await syncClerkUser(world.execution(), { clerkId: "clerk-pat", email: "pat@acme.com", emailVerified: true });
  expect(again).not.toBe(ids.pat);
  expect(JSON.stringify(plans())).not.toContain(again);
});

test("without an agent server the files still go", async () => {
  delete process.env.FLUE_MATE_URL;
  await deleteMine._handler(world.execution(), {});
  const [job] = plans();
  await rest();
  await run(job.args);
  expect([asked, said]).toEqual([[], []]);
  expect(files).toContain("_storage:profile-home");
});
