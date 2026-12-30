import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ensureDatabase } from "../apps/agents/flue/scripts/ensure-database.mjs";

// Flue's own way into Postgres (apps/agents/flue/scripts/ensure-database.mjs):
// a role that owns its database and can open no other, and who is given which
// key in docker-compose.yml.

const ADMIN = "postgresql://postgres:root-word@postgres:5432";
const FLUE = "postgresql://flue:it%27s@postgres:5432/flue";

/** A server that has these, and what was asked of it. */
function server({ roles = ["postgres"], databases = ["postgres", "convex_self_hosted"], tables = [] } = {}) {
  const asked = [], open = new Set();
  const connect = async (address) => {
    const { username, pathname } = new URL(address);
    const here = `${username}@${pathname.slice(1)}`;
    open.add(here);
    return {
      end: async () => void open.delete(here),
      query: async (sql) => {
        const named = /= '([^']+)'$/.exec(sql)?.[1];
        if (sql.startsWith("select 1 from pg_roles")) return roles.includes(named) ? [{}] : [];
        if (sql.startsWith("select 1 from pg_database")) return databases.includes(named) ? [{}] : [];
        if (sql.startsWith("select datname")) return databases.map((datname) => ({ datname }));
        if (sql.startsWith("select n.nspname")) return tables;
        const made = /^create database "(\w+)"/.exec(sql)?.[1];
        if (made) databases.push(made);
        asked.push(`${here}: ${sql}`);
        return [];
      },
    };
  };
  return { asked, open, connect };
}

test("a new server: a role without powers, its database, and every other one closed to it", async () => {
  const { asked, open, connect } = server();
  expect(await ensureDatabase({ databaseUrl: FLUE, adminUrl: ADMIN, connect })).toBe(false);
  expect(asked).toEqual([
    "postgres@postgres: set log_min_error_statement = panic",
    'postgres@postgres: create role "flue"',
    `postgres@postgres: alter role "flue" with login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password 'it''s'`,
    'postgres@postgres: create database "flue" owner "flue"',
    ...["postgres", "convex_self_hosted", "flue"].map((name) => `postgres@postgres: revoke connect, temporary on database "${name}" from public`),
  ]);
  expect(open.size).toBe(0);
});

test("a server where Flue was the superuser: its database and tables are handed over, and nothing is made again", async () => {
  const { asked, connect } = server({ roles: ["postgres", "flue"], databases: ["convex_self_hosted", "flue"], tables: [{ schema: "public", name: "flue_meta" }, { schema: "public", name: 'odd"name' }] });
  expect(await ensureDatabase({ databaseUrl: FLUE, adminUrl: ADMIN, connect })).toBe(true);
  expect(asked.filter((line) => / create /.test(line))).toEqual([]);
  expect(asked).toContain('postgres@postgres: alter database "flue" owner to "flue"');
  expect(asked.slice(-2)).toEqual(['postgres@flue: alter table "public"."flue_meta" owner to "flue"', 'postgres@flue: alter table "public"."odd""name" owner to "flue"']);
});

test("without the superuser's address only the database is made, as before", async () => {
  const { asked, connect } = server();
  await ensureDatabase({ databaseUrl: `${ADMIN}/flue`, connect });
  expect(asked).toEqual(['postgres@postgres: create database "flue"']);
});

test("a role that is the superuser, or has no password, is refused before anything is done", async () => {
  const { open, connect } = server();
  for (const databaseUrl of [`${ADMIN}/flue`, "postgresql://flue@postgres:5432/flue", "postgresql://flue:x@postgres:5432"]) await expect(ensureDatabase({ databaseUrl, adminUrl: ADMIN, connect })).rejects.toThrow("DATABASE_URL");
  expect(open.size).toBe(0);
});

test("in docker-compose.yml no server that goes on running holds a key it does not need", () => {
  const { services } = Bun.YAML.parse(readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8"));
  const holding = (word) => Object.keys(services).filter((name) => JSON.stringify(services[name].environment ?? {}).includes(word)).sort();
  expect(holding("${POSTGRES_PASSWORD")).toEqual(["convex", "database", "postgres"]);
  expect(holding("${INSTANCE_SECRET")).toEqual(["convex", "setup"]);
  expect(holding("${AI_KEY_ENC_SECRET")).toEqual(["setup"]);
  expect(services.flue.environment.DATABASE_URL).toStartWith("postgresql://flue:${FLUE_DB_PASSWORD");
  expect(services.flue.depends_on.database.condition).toBe("service_completed_successfully");
  for (const once of ["database", "setup"]) expect(services[once].restart).toBe("no");
});
