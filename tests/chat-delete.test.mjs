import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "../apps/agents/flue/node_modules/hono/dist/index.js";

// Deleting conversations for good (apps/agents/flue/src/chat-delete.ts), on
// Flue's own runtime with a scripted model and a SQLite file. The statements
// are the ones Postgres gets; the tables it has are read from its adapter.

const from = `${import.meta.dir}/../apps/agents/flue/src`;
const load = (name) => import(Bun.resolveSync(name, from));
const { useModel, useSubagent, defineSubagent, init } = await load("@flue/runtime");
await import("./node-sqlite.mjs");
const { start, sqlite } = await load("@flue/runtime/node");
const { postgres } = await load("@flue/postgres");
const { createAgentRouter } = await load("@flue/runtime/routing");
const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await load("@earendil-works/pi-ai/providers/faux");
const { BY_PATH, chatsDelete, sqliteStore } = await import("../apps/agents/flue/src/chat-delete.ts");
const { requireAccessToken } = await import("../apps/agents/flue/src/access.ts");

const faux = fauxProvider({ provider: "faux" });
const helper = defineSubagent({ name: "helper", description: "Helps", agent: () => "You help." });
function Mate() {
  useModel(`faux/${faux.models[0].id}`);
  useSubagent(helper);
  return "You are a mate.";
}
function MicroAppBuilder() {
  useModel(`faux/${faux.models[0].id}`);
  return "You build apps.";
}
const agents = { mate: Mate, "micro-app-builder": MicroAppBuilder };

let flue, folder, file, db, app, errors;
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "chat-delete-"));
  file = join(folder, "flue.db");
  errors = spyOn(console, "error").mockImplementation(() => {});
  flue = await start({ agents: [Mate, MicroAppBuilder], providers: [faux.provider], db: sqlite(file) });
  db = new Database(file);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("CREATE TABLE casuro_agent_steps (id text PRIMARY KEY, instance_id text NOT NULL)");
  app = new Hono();
  app.use("*", requireAccessToken(() => "word"));
  app.route("/agents/mate", createAgentRouter(Mate));
  app.post("/jobs/chats-delete", chatsDelete(agents, sqliteStore(file), 30));
});
afterAll(async () => {
  await flue?.stop();
  db?.close();
  errors.mockRestore();
  rmSync(folder, { recursive: true, force: true });
});
beforeEach(() => faux.setResponses([]));

const tables = () => db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(({ name }) => name).filter((name) => name !== "flue_meta");
/** How many rows of each table say this id, whichever column says it. */
const rowsOf = (id) =>
  Object.fromEntries(tables().map((table) => [table, db.query(`SELECT * FROM ${table}`).all().filter((row) => Object.values(row).some((value) => typeof value === "string" && value.split(/[^\w:-]/).includes(id))).length]).filter(([, count]) => count > 0));
const everything = () => Object.fromEntries(tables().map((table) => [table, db.query(`SELECT * FROM ${table}`).all()]));
const remove = async (chats, headers = { Authorization: "Bearer word" }) => {
  const res = await app.request("/jobs/chats-delete", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ chats }) });
  return { status: res.status, body: await res.json() };
};
const until = async (true_) => {
  for (let i = 0; i < 400; i++) if (await true_()) return; else await new Promise((resolve) => setTimeout(resolve, 5));
  throw new Error("waited too long");
};
const settled = (id) => () => {
  const all = db.query("SELECT status FROM flue_agent_submissions WHERE session_key LIKE ?").all(`%"${id}"%`);
  return all.length > 0 && all.every(({ status }) => status === "settled");
};
async function talk(agent, id, said = "Hello.", message = "Hi") {
  faux.setResponses([].concat(said).map((one) => (typeof one === "string" ? fauxAssistantMessage(one) : one)));
  await init(agent, { id }).dispatch(typeof message === "string" ? message : { message });
  await until(settled(id));
  db.query("INSERT INTO casuro_agent_steps VALUES (?, ?)").run(`tool:${id}`, id);
}
const PICTURE = { kind: "user", body: "Look", attachments: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }] };

test("a conversation goes with its pictures, steps and sub-agents, and nobody else's does", async () => {
  await talk(Mate, "m1", [fauxAssistantMessage([fauxToolCall("task", { agent: "helper", prompt: "Look it up" })], { stopReason: "toolUse" }), "Found it.", "Here it is."], PICTURE);
  const near = [[Mate, "m10"], [Mate, "m"], [Mate, "ch:c1:ag:m1"], [MicroAppBuilder, "m1"]];
  const before = rowsOf("m1");
  for (const table of ["flue_agent_submissions", "flue_conversation_streams", "flue_conversation_stream_batches", "flue_attachments", "casuro_agent_steps"]) expect(before[table]).toBeGreaterThan(0);
  expect(JSON.stringify(everything())).toContain("child_session_retained");
  // Only the one named in full: not an id it starts, or ends, or another agent's by the same id.
  db.query("DELETE FROM casuro_agent_steps").run();
  for (const [agent, id] of near) await talk(agent, id);
  db.query("INSERT INTO flue_conversation_fold_checkpoints (path, head_offset, incarnation, format_version, data) VALUES ('agents/Mate/m1', '0', 'x', 1, 'said'), ('agents/Mate/m10', '0', 'x', 1, 'said')").run();
  db.query("INSERT INTO flue_submission_chunks SELECT submission_id, 'a', 0, 1, session_key FROM flue_agent_submissions").run();
  // Steps are kept by id alone; ids are never shared between agents here.
  db.query("DELETE FROM casuro_agent_steps WHERE instance_id = 'm1'").run();
  const all = everything();
  const session = 'agent-session:["Mate","m1","default","default"]';
  const messages = all.flue_agent_submissions.filter((row) => row.session_key === session).map((row) => row.submission_id);
  const mine = (row) => [row.path, row.stream_path].includes("agents/Mate/m1") || messages.includes(row.submission_id);
  const kept = Object.fromEntries(Object.entries(all).map(([table, rows]) => [table, rows.filter((row) => !mine(row))]));

  expect(await remove([{ agent: "mate", id: "m1" }])).toEqual({ status: 200, body: { state: "deleted" } });
  expect(everything()).toEqual(kept);
  expect(JSON.stringify(everything())).not.toContain("Look it up");

  // Again, and for one that never was: fine, and nothing more goes.
  expect((await remove([{ agent: "mate", id: "m1" }, { agent: "mate", id: "never" }])).status).toBe(200);
  expect(everything()).toEqual(kept);
});

test("a turn under way is stopped; what has not settled stays whole until it has", async () => {
  let answer;
  await talk(Mate, "other");
  faux.setResponses([() => new Promise((resolve) => (answer = resolve))]);
  await init(Mate, { id: "busy" }).dispatch("Work");
  await until(() => answer);
  // Another process holds it: marked as running, by nobody here.
  const stuck = "INSERT INTO flue_agent_submissions (submission_id, session_key, kind, payload, status, accepted_at) VALUES ('s1', 'agent-session:[\"Mate\",\"held\",\"default\",\"default\"]', 'dispatch', '{}', 'joined', 1)";
  db.query(stuck).run();
  db.query("INSERT INTO casuro_agent_steps VALUES ('s', 'held')").run();
  expect(await remove([{ agent: "mate", id: "held" }, { agent: "mate", id: "other" }])).toMatchObject({ status: 409, body: { left: ["held"] } });
  expect(rowsOf("held").casuro_agent_steps).toBe(1);
  expect(rowsOf("other")).toEqual({});
  db.query("UPDATE flue_agent_submissions SET status = 'settled' WHERE submission_id = 's1'").run();
  expect((await remove([{ agent: "mate", id: "held" }])).status).toBe(200);
  expect(rowsOf("held")).toEqual({});

  // One that is told to stop and takes its time.
  expect(await remove([{ agent: "mate", id: "busy" }])).toMatchObject({ status: 409, body: { left: ["busy"] } });
  expect(db.query("SELECT status FROM flue_agent_submissions WHERE abort_requested_at IS NOT NULL").all()).toHaveLength(1);
  answer(fauxAssistantMessage("Too late."));
  await until(async () => (await remove([{ agent: "mate", id: "busy" }])).status === 200);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(rowsOf("busy")).toEqual({});
});

test("only with the token, and only for conversations that can be", async () => {
  expect((await remove([], {})).status).toBe(401);
  for (const chats of [undefined, "m1", [{ id: "m1" }], [{ agent: "mate", id: "" }], [{ agent: "constructor", id: "a" }], [null], Array(101).fill({ agent: "mate", id: "a" })]) expect((await remove(chats)).status).toBe(400);
});

test("a server whose conversations cannot be reached does not say they are gone", async () => {
  const bare = new Hono().post("/", chatsDelete(agents, null));
  const ask = (to) => to.request("/", { method: "POST", body: JSON.stringify({ chats: [{ agent: "mate", id: "m" }] }) });
  expect((await ask(bare)).status).toBe(501);
  const down = async () => { throw new Error("down"); };
  expect((await ask(new Hono().post("/", chatsDelete(agents, { query: down, tables: down, transaction: down })))).status).toBe(502);
});

test("every table Flue makes is deleted from, in Postgres and in SQLite", async () => {
  const made = new Set(tables());
  const query = async (sql) => {
    const table = /CREATE TABLE IF NOT EXISTS (\w+)/.exec(sql)?.[1];
    if (table && table !== "flue_meta") made.add(table);
    return [];
  };
  await postgres({ query, transaction: (work) => work({ query }), close: async () => {} }).migrate();
  expect(made.size).toBeGreaterThan(7);
  expect([...made].sort()).toEqual([...Object.keys(BY_PATH), "flue_agent_submissions", "flue_submission_chunks", "casuro_agent_steps"].sort());
});
