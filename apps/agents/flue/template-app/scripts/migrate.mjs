// Applies the SQL migrations in drizzle/ to DATABASE_URL, in order, each in
// its own transaction, and records each in __casuro_migrations. Running it
// again applies nothing new. The release job runs it against a copy of the
// live database first, then against live; it needs only `postgres`, not
// drizzle-kit, so it also runs from the release image.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { MIGRATIONS_TABLE, planMigrations, splitStatements } from "./lib/migrations.mjs";

const dir = join(process.cwd(), "drizzle");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const files = readdirSync(dir)
  .filter((name) => name.endsWith(".sql"))
  .map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") }));

// prepare: false and transaction-scoped locks because the URL may go through
// Neon's pooler, which hands each transaction to any server connection.
const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
// Any fixed number; it keeps two runs from applying the same migration.
const LOCK = 7_204_517_001;

try {
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${LOCK})`;
    await tx.unsafe(
      `create table if not exists ${MIGRATIONS_TABLE} (name text primary key, hash text not null, applied_at timestamptz not null default now())`,
    );
  });

  let count = 0;
  for (;;) {
    const done = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${LOCK})`;
      const applied = await tx.unsafe(`select name, hash from ${MIGRATIONS_TABLE} order by name`);
      const [next] = planMigrations(files, applied);
      if (!next) return true;
      console.log(`Applying ${next.name}`);
      for (const statement of splitStatements(next.sql)) await tx.unsafe(statement);
      await tx.unsafe(`insert into ${MIGRATIONS_TABLE} (name, hash) values ($1, $2)`, [next.name, next.hash]);
      return false;
    });
    if (done) break;
    count++;
  }
  console.log(count ? `Applied ${count} migration${count === 1 ? "" : "s"}` : "Database is up to date");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
