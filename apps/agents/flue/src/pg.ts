import { Pool } from "pg";

// One way into Postgres, for the conversation store (db.ts) and for what
// deletes from it (chat-delete.ts).

type Query = (text: string, params?: readonly unknown[]) => Promise<Record<string, unknown>[]>;

export function pgRunner(connectionString: string, max?: number) {
  const pool = new Pool({ connectionString, ...(max ? { max } : {}) });
  const query: Query = async (text, params) => (await pool.query(text, params as unknown[])).rows;
  return {
    query,
    async transaction<T>(fn: (tx: { query: Query }) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      let released = false;
      try {
        await client.query("BEGIN");
        const result = await fn({
          query: async (text, params) =>
            (await client.query(text, params as unknown[])).rows,
        });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        // Never let a failed ROLLBACK mask the real error, and never return a
        // connection in unknown transaction state to the pool - release(err)
        // destroys it instead.
        let rollbackFailed = false;
        try {
          await client.query("ROLLBACK");
        } catch {
          rollbackFailed = true;
        }
        client.release(rollbackFailed ? (error as Error) : undefined);
        released = true;
        throw error;
      } finally {
        if (!released) client.release();
      }
    },
    close: () => pool.end(),
  };
}
