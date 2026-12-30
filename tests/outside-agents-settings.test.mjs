import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { connect, list, newToken, remove, sentSince, setAutoSend, setEnabled } from "../apps/web/convex/mates/outsideSettings.ts";
import { backend } from "./micro-apps-db.mjs";

// Settings > Agents (convex/mates/outsideSettings.ts): a person
// connects, sees and changes their own agents and nobody else's.

const ACME = "organizations:acme";
const URL_ = "https://api2.cursor.sh/automations/webhook/1";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const VAULT = Object.keys(process.env).filter((k) => k.startsWith("VAULT_"));

const saved = {};
beforeAll(() => {
  for (const key of ["AI_KEY_ENC_SECRET", ...VAULT]) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.AI_KEY_ENC_SECRET = Buffer.alloc(32, 7).toString("base64");
});
afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function world() {
  const people = ["pat", "sam"];
  return backend({
    organizations: [{ _id: ACME, name: "Acme" }],
    users: people.map((id) => ({ _id: `users:${id}`, clerkId: id })),
    memberships: people.map((id) => ({ _id: `memberships:${id}`, orgId: ACME, userId: `users:${id}`, role: id === "sam" ? "owner" : "member", status: "active" })),
  });
}
const details = { organizationId: ACME, kind: "grok_bot", name: " Grok Bot ", webhookUrl: ` ${URL_} `, webhookKey: "crsr_key" };

test("connecting gives the token once and keeps neither it nor the key in the open", async () => {
  const b = world();
  const { agentId, token } = await b.call(connect, details, "pat");
  const [row] = b.rows("mateOutsideAgents");
  expect(row).toMatchObject({ name: "Grok Bot", ownerId: "users:pat", tokenHash: sha(token), webhookUrl: URL_, enabled: true });
  const [shown] = await b.call(list, { organizationId: ACME }, "pat");
  expect(shown).toEqual({ agentId, name: "Grok Bot", kind: "grok_bot", enabled: true, autoSend: false, lastSeenAt: undefined, hasWebhook: true, watching: false, tasks: [] });
  expect(JSON.stringify(row)).not.toContain(token);
  expect(JSON.stringify(row)).not.toContain("crsr_key");
});

test("the key may be pasted as the whole header", async () => {
  const { decryptSecret } = await import("../apps/web/convex/lib/keycrypto.ts");
  for (const webhookKey of ["Authorization: Bearer crsr_key", "Bearer crsr_key", " crsr_key\n"]) {
    const b = world();
    await b.call(connect, { ...details, webhookKey }, "pat");
    expect(await decryptSecret(b.rows("mateOutsideAgents")[0].webhookKeySealed)).toBe("crsr_key");
  }
});

test("a wrong address or key is refused in plain words, and nothing is saved", async () => {
  const b = world();
  for (const webhookUrl of ["", "http://x", "https://example.com/hook", URL_.replace("https", "http")]) {
    await expect(b.call(connect, { ...details, webhookUrl }, "pat")).rejects.toThrow("not a Grok Bot address");
  }
  for (const webhookKey of ["", "Bearer ", "two words"]) {
    await expect(b.call(connect, { ...details, webhookKey }, "pat")).rejects.toThrow("key does not look right");
  }
  expect(b.rows("mateOutsideAgents")).toHaveLength(0);
});

test("Muse connects with a name alone, and an address given for it is not kept", async () => {
  for (const extra of [{}, { webhookUrl: URL_, webhookKey: "crsr_key" }]) {
    const b = world();
    const { token } = await b.call(connect, { organizationId: ACME, kind: "muse", name: "Muse", ...extra }, "pat");
    expect(token).toStartWith("coa_");
    const [row] = b.rows("mateOutsideAgents");
    expect(row.kind).toBe("muse");
    expect(row.webhookUrl).toBeUndefined();
    expect(row.webhookKeySealed).toBeUndefined();
    expect((await b.call(list, { organizationId: ACME }, "pat"))[0]).toMatchObject({ kind: "muse", hasWebhook: false });
  }
});

test("two agents of one person never share a name", async () => {
  const b = world();
  await b.call(connect, details, "pat");
  await expect(b.call(connect, { ...details, name: "grok bot  " }, "pat")).rejects.toThrow("already have an agent called Grok Bot");
  await b.call(connect, details, "sam");
  expect(b.rows("mateOutsideAgents")).toHaveLength(2);
});

test("an agent is its owner's alone, an admin included, and closed once they leave", async () => {
  const b = world();
  const { agentId } = await b.call(connect, details, "pat");
  expect(await b.call(list, { organizationId: ACME }, "sam")).toEqual([]);
  const changes = [[setEnabled, { agentId, enabled: false }], [setAutoSend, { agentId, on: true }], [newToken, { agentId }], [remove, { agentId }]];
  for (const [fn, args] of changes) await expect(b.call(fn, args, "sam")).rejects.toThrow("This agent is gone");
  await b.ctx.db.patch("memberships:pat", { status: "inactive" });
  expect(await b.call(list, { organizationId: ACME }, "pat")).toEqual([]);
  await expect(b.call(list, { organizationId: ACME }, null)).rejects.toThrow();
  for (const [fn, args] of [...changes, [connect, details]]) {
    await expect(b.call(fn, args, "pat")).rejects.toThrow();
    await expect(b.call(fn, args, null)).rejects.toThrow();
  }
  expect(b.rows("mateOutsideAgents")).toHaveLength(1);
});

test("a new token replaces the old one and says when the agent was last seen", async () => {
  const b = world();
  const { agentId, token } = await b.call(connect, details, "pat");
  expect(await b.call(newToken, { agentId }, "pat")).not.toHaveProperty("seenBefore");
  await b.ctx.db.patch(agentId, { lastSeenAt: 5 });
  const next = await b.call(newToken, { agentId }, "pat");
  expect(next.seenBefore).toBe(5);
  expect(next.token).not.toBe(token);
  expect(b.rows("mateOutsideAgents")[0].tokenHash).toBe(sha(next.token));
});

test("the list shows the five newest tasks by their first line, and turning off and removing work", async () => {
  const b = world();
  const { agentId } = await b.call(connect, details, "pat");
  for (let i = 1; i <= 6; i++) {
    b.add("mateOutsideTasks", { agentId, state: "submitted", createdAt: i, brief: i === 6 ? `\n  ${"x".repeat(300)}\nsecond` : `Task ${i}\nprivate detail` });
  }
  const [agent] = await b.call(list, { organizationId: ACME }, "pat");
  expect(agent.tasks.map((t) => t.createdAt)).toEqual([6, 5, 4, 3, 2]);
  expect(agent.tasks[0].title).toHaveLength(120);
  expect(agent.tasks[1].title).toBe("Task 5");
  await b.call(setEnabled, { agentId, enabled: false }, "pat");
  expect((await b.call(list, { organizationId: ACME }, "pat"))[0].enabled).toBe(false);
  await b.call(remove, { agentId }, "pat");
  expect(await b.call(list, { organizationId: ACME }, "pat")).toEqual([]);
});

test("sending without asking is off until turned on, kept with a new code, and gone with the agent", async () => {
  const b = world();
  const { agentId } = await b.call(connect, details, "pat");
  const auto = async () => (await b.call(list, { organizationId: ACME }, "pat"))[0].autoSend;
  expect(await auto()).toBe(false);
  await b.call(setAutoSend, { agentId, on: true }, "pat");
  await b.call(newToken, { agentId }, "pat");
  expect(await auto()).toBe(true);
  await b.call(setAutoSend, { agentId, on: false }, "pat");
  expect(await auto()).toBe(false);
  await b.call(setAutoSend, { agentId, on: true }, "pat");
  await b.call(remove, { agentId }, "pat");
  await b.call(connect, details, "pat");
  expect(await auto()).toBe(false);
});

test("what each agent was sent since a moment is counted for its owner alone, one that was sent nothing included", async () => {
  const b = world();
  const connected = async (more, who = "pat") => (await b.call(connect, { ...details, ...more }, who)).agentId;
  const grok = await connected({}), second = await connected({ name: "Second" });
  const muse = await connected({ kind: "muse", name: "Muse" });
  const theirs = await connected({}, "sam");
  for (const [agentId, createdAt] of [[grok, 9], [grok, 10], [grok, 11], [second, 12], [theirs, 13]]) b.add("mateOutsideTasks", { agentId, state: "completed", createdAt, brief: "Private" });
  const sent = async (who, since = 10) => (await b.call(sentSince, { organizationId: ACME, since }, who)).sort((x, y) => y.tasks - x.tasks);
  expect(await sent("pat")).toEqual([{ agentId: grok, kind: "grok_bot", tasks: 2 }, { agentId: second, kind: "grok_bot", tasks: 1 }, { agentId: muse, kind: "muse", tasks: 0 }]);
  expect(await sent("sam")).toEqual([{ agentId: theirs, kind: "grok_bot", tasks: 1 }]);
  await expect(sent(null)).rejects.toThrow();
  await b.ctx.db.patch("memberships:pat", { status: "inactive" });
  expect(await sent("pat")).toEqual([]);
});

test("a count stops at what one query may read", async () => {
  const b = world();
  const { agentId } = await b.call(connect, details, "pat");
  for (let i = 0; i < 405; i++) b.add("mateOutsideTasks", { agentId, state: "submitted", createdAt: 5, brief: "x" });
  expect(await b.call(sentSince, { organizationId: ACME, since: 1 }, "pat")).toEqual([{ agentId, kind: "grok_bot", tasks: 400 }]);
});
