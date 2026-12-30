import { postgres } from "@flue/postgres";
import { sqlite } from "@flue/runtime/node";
import { pgRunner } from "./pg";

// Durable conversation store: conversations must survive redeploys, so
// production runs against Postgres. Without DATABASE_URL (local dev),
// FLUE_DEV_DB names a SQLite file that holds them: Flue's built-in dev
// store is a file too, but its dev server deletes that one at every start.
// With neither we export undefined, which keeps that built-in store - same
// behavior as having no db.ts at all.

export default process.env.DATABASE_URL
  ? postgres(pgRunner(process.env.DATABASE_URL))
  : process.env.FLUE_DEV_DB
    ? sqlite(process.env.FLUE_DEV_DB)
    : undefined;
