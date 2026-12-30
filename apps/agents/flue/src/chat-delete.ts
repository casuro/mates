import { createSessionStorageKey, SUBMISSION_HARNESS_NAME, SUBMISSION_SESSION_NAME } from "@flue/runtime/adapter";
import { agentStreamPath, resolveAgentIdentity } from "@flue/runtime/internal";
import { createAgentRouter } from "@flue/runtime/routing";
import type { Handler } from "hono";
import { pgRunner } from "./pg";
import { dropHeldSteps } from "./steps";

// Deletes conversations for good, for an account that was deleted.
//
// Flue has no way to delete one, so its rows are deleted here, each
// conversation in one transaction. Flue keys them by the agent's own name
// ("Mate", not the "mate" of its address) and the instance id: the stream,
// its batches, checkpoint and attachments by path, the messages by session
// key. Both are matched whole, never by their start. A sub-agent has no key
// of its own: its records are in its parent's stream, its steps under its
// parent's id.
//
// A turn under way is stopped first, and a conversation with a message that
// has not settled is left as it is, for the caller to ask again. Once the
// stream's row is gone Flue refuses to write to it. A checkpoint, a step or
// a message that was already on its way can still land after that, so the
// caller asks once more, later (convex mates/leaving.ts).

type Agent = Parameters<typeof createAgentRouter>[0];
type Query = (sql: string, params?: readonly unknown[]) => Promise<Record<string, unknown>[]>;
/** Statements here use $1 once each, which the SQLite store relies on. */
export interface ChatStore {
  tables(): Promise<Set<string>>;
  query: Query;
  transaction<T>(work: (tx: { query: Query }) => Promise<T>): Promise<T>;
}
export interface Chat {
  /** The agent as its address names it. */
  agent: string;
  id: string;
}

/** What holds a conversation, by the column with its path. The *_chunks tables are SQLite's (Flue spills large values there). */
export const BY_PATH: Readonly<Record<string, string>> = {
  flue_conversation_streams: "path",
  flue_conversation_stream_batches: "path",
  flue_conversation_stream_batch_chunks: "path",
  flue_conversation_fold_checkpoints: "path",
  flue_conversation_fold_checkpoint_chunks: "path",
  flue_attachment_chunks: "stream_path",
  flue_attachments: "stream_path",
};
const STEPS = "casuro_agent_steps";

/** The most one request may name. */
const MAX_CHATS = 100;
/** How long a request waits for the turns it stopped. */
const SETTLE_MS = 15_000;

class UnderWay extends Error {}

const sessionOf = (agent: string, id: string) => createSessionStorageKey(agent, id, SUBMISSION_HARNESS_NAME, SUBMISSION_SESSION_NAME);

async function deleteChat(store: ChatStore, tables: Set<string>, agent: string, id: string): Promise<void> {
  const session = sessionOf(agent, id);
  const path = agentStreamPath(agent, id);
  await store.transaction(async ({ query }) => {
    await query("DELETE FROM flue_submission_chunks WHERE submission_id IN (SELECT submission_id FROM flue_agent_submissions WHERE session_key = $1)", [session]);
    const messages = await query("DELETE FROM flue_agent_submissions WHERE session_key = $1 RETURNING status", [session]);
    // Thrown, so all of it is rolled back.
    if (messages.some(({ status }) => status !== "settled")) throw new UnderWay("a turn is still under way");
    // The stream's row first: a write under way holds it, and none begins without it.
    for (const [table, column] of Object.entries(BY_PATH)) if (tables.has(table)) await query(`DELETE FROM ${table} WHERE ${column} = $1`, [path]);
    if (tables.has(STEPS)) await query(`DELETE FROM ${STEPS} WHERE instance_id = $1`, [id]);
  });
  dropHeldSteps(id);
}

/** The job: `{ chats: [{ agent, id }] }`. 200 only when every one of them is gone. */
export function chatsDelete(agents: Record<string, Agent>, store: ChatStore | null = ownStore(), settleMs = SETTLE_MS): Handler {
  return async (c) => {
    const { chats } = (await c.req.json().catch(() => ({}))) as { chats?: unknown };
    const known = (chat: Partial<Chat> | null) => typeof chat?.id === "string" && chat.id !== "" && typeof chat.agent === "string" && Object.hasOwn(agents, chat.agent);
    if (!Array.isArray(chats) || chats.length > MAX_CHATS || !chats.every(known)) return c.json({ error: `chats must be at most ${MAX_CHATS} of { agent, id }` }, 400);
    // Flue's built-in development store cannot be reached from here.
    if (!store) return c.json({ error: "Set DATABASE_URL or FLUE_DEV_DB: conversations are in Flue's own store" }, 501);
    const named = (chats as Chat[]).map(({ agent, id }) => ({ agent: agents[agent], name: resolveAgentIdentity(agents[agent])!, id }));
    const left: string[] = [];
    try {
      const underWay = async ({ name, id }: (typeof named)[number]) =>
        (await store.query("SELECT 1 FROM flue_agent_submissions WHERE session_key = $1 AND status <> 'settled' LIMIT 1", [sessionOf(name, id)])).length > 0;
      let going: typeof named = [];
      for (const chat of named) {
        if (!(await underWay(chat))) continue;
        going.push(chat);
        const stopped = await createAgentRouter(chat.agent).request(`/${encodeURIComponent(chat.id)}/abort`, { method: "POST" });
        if (!stopped.ok) console.error("[chats] a turn was not stopped", chat.id, stopped.status);
      }
      for (const until = Date.now() + settleMs; going.length > 0 && Date.now() < until; ) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(250, settleMs)));
        const still = await Promise.all(going.map(underWay));
        going = going.filter((_, i) => still[i]);
      }
      const tables = await store.tables();
      for (const { name, id } of named) {
        await deleteChat(store, tables, name, id).catch((error: unknown) => {
          left.push(id);
          console.error("[chats] not deleted", id, error instanceof Error ? error.message : String(error));
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[chats] not deleted", message);
      return c.json({ error: message }, 502);
    }
    return left.length > 0 ? c.json({ error: "Not all of it is deleted", left }, 409) : c.json({ state: "deleted" }, 200);
  };
}

function ownStore(): ChatStore | null {
  if (process.env.DATABASE_URL) return pgStore(process.env.DATABASE_URL);
  return process.env.FLUE_DEV_DB ? sqliteStore(process.env.FLUE_DEV_DB) : null;
}

function pgStore(url: string): ChatStore {
  const { query, transaction } = pgRunner(url, 2);
  return {
    query,
    transaction,
    tables: async () => new Set((await query("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()")).map((row) => String(row.table_name))),
  };
}

/** The file FLUE_DEV_DB names (db.ts), opened for each use. Flue made its tables. */
export function sqliteStore(file: string): ChatStore {
  const open = async <T>(work: (query: Query, exec: (sql: string) => void) => Promise<T>): Promise<T> => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      return await work(async (sql, params = []) => {
        const statement = db.prepare(sql.replaceAll("$1", "?"));
        const values = params as string[];
        if (/^SELECT|RETURNING/.test(sql)) return statement.all(...values) as Record<string, unknown>[];
        statement.run(...values);
        return [];
      }, (sql) => db.exec(sql));
    } finally {
      db.close();
    }
  };
  return {
    query: (sql, params) => open((query) => query(sql, params)),
    tables: () => open(async (query) => new Set((await query("SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => String(row.name)))),
    transaction: (work) =>
      open(async (query, exec) => {
        exec("BEGIN IMMEDIATE");
        try {
          const result = await work({ query });
          exec("COMMIT");
          return result;
        } catch (error) {
          exec("ROLLBACK");
          throw error;
        }
      }),
  };
}
