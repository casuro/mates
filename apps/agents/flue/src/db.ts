import { postgres, type PostgresQuery } from "@flue/postgres";
import { sqlite } from "@flue/runtime/node";
import { Pool } from "pg";

// Durable conversation store: conversations must survive redeploys, so
// production runs against Postgres. Without DATABASE_URL (local dev),
// FLUE_DEV_DB names a SQLite file that holds them: Flue's built-in dev
// store is a file too, but its dev server deletes that one at every start.
// With neither we export undefined, which keeps that built-in store - same
// behavior as having no db.ts at all.

function makeAdapter(connectionString: string) {
  const pool = new Pool({ connectionString });
  const rows: PostgresQuery = async (text, params) =>
    (await pool.query(text, params as unknown[])).rows;
  return postgres({
    query: rows,
    async transaction(fn) {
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
        // connection in unknown transaction state to the pool — release(err)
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
  });
}

export default process.env.DATABASE_URL
  ? makeAdapter(process.env.DATABASE_URL)
  : process.env.FLUE_DEV_DB
    ? sqlite(process.env.FLUE_DEV_DB)
    : undefined;
