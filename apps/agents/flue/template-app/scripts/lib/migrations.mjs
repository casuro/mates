import { createHash } from "node:crypto";

// The part of scripts/migrate.mjs that needs no database, kept apart so it
// can be tested: which migrations to run, in what order, and how to split one.

export const MIGRATIONS_TABLE = "__casuro_migrations";
export const BREAKPOINT = "--> statement-breakpoint";

export function hashSql(sql) {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

// drizzle-kit names migrations 0000_name.sql, 0001_name.sql, ... so the
// file name gives the order.
export function sortMigrations(files) {
  return [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// files: [{ name, sql }] found in drizzle/; applied: [{ name, hash }] read
// from the migrations table. Returns the migrations still to run, in order,
// or throws when the history does not add up: an applied migration that was
// edited or deleted, or a new one that sorts before one already applied
// (it would run after it, which is not what its author tested).
export function planMigrations(files, applied) {
  const ordered = sortMigrations(files);
  const byName = new Map(ordered.map((f) => [f.name, f]));
  const appliedNames = new Set();
  for (const row of applied) {
    const file = byName.get(row.name);
    if (!file) throw new Error(`Migration ${row.name} was applied but its file is gone from drizzle/`);
    if (hashSql(file.sql) !== row.hash) {
      throw new Error(`Migration ${row.name} was changed after it was applied; write a new migration instead`);
    }
    appliedNames.add(row.name);
  }
  const lastApplied = ordered.reduce((last, f, i) => (appliedNames.has(f.name) ? i : last), -1);
  const pending = [];
  ordered.forEach((f, i) => {
    if (appliedNames.has(f.name)) return;
    if (i < lastApplied) {
      throw new Error(`Migration ${f.name} sorts before migrations already applied; give it a later number`);
    }
    pending.push({ name: f.name, sql: f.sql, hash: hashSql(f.sql) });
  });
  return pending;
}

// drizzle-kit separates statements with a breakpoint comment; a hand-written
// migration without one is a single statement list run as it is.
export function splitStatements(sql) {
  return sql
    .split(BREAKPOINT)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
