// Makes the database DATABASE_URL names, and with ADMIN_DATABASE_URL also the
// role it signs in as: one that owns this database and can open no other on
// the server, Convex's among them. Run before Flue starts (docker-compose.yml,
// railway-template.md); running it again only sets the role's password. A
// database from when Flue signed in as the superuser is handed to its role.
import process from "node:process";
import { URL } from "node:url";
import pg from "pg";

const { escapeIdentifier: id, escapeLiteral: text } = pg;
const at = (url, database) => Object.assign(new URL(url), { pathname: `/${encodeURIComponent(database)}` }).href;

/** Whether the database was there already. Without an `owner` it belongs to whoever makes it. */
async function makeDatabase(query, name, owner) {
  const there = (await query(`select 1 from pg_database where datname = ${text(name)}`)).length > 0;
  if (!there) await query(`create database ${id(name)}${owner ? ` owner ${id(owner)}` : ""}`);
  else if (owner) await query(`alter database ${id(name)} owner to ${id(owner)}`);
  return there;
}

/** `connect` gives { query, end } for an address; query answers with rows. */
export async function ensureDatabase({ databaseUrl, adminUrl, connect }) {
  const wanted = new URL(databaseUrl);
  const [name, role, password] = [wanted.pathname.slice(1), wanted.username, wanted.password].map(decodeURIComponent);
  const own = Boolean(adminUrl);
  if (own && (!name || !role || !password)) throw new Error("DATABASE_URL needs a user, a password and a database");
  if (own && role === decodeURIComponent(new URL(adminUrl).username)) throw new Error("DATABASE_URL signs in as the superuser: give it a user of its own");

  const server = await connect(at(adminUrl || databaseUrl, "postgres"));
  let there;
  try {
    if (own) {
      // A statement that fails would be written to the server's log, password and all.
      await server.query("set log_min_error_statement = panic");
      if (!(await server.query(`select 1 from pg_roles where rolname = ${text(role)}`)).length) await server.query(`create role ${id(role)}`);
      await server.query(`alter role ${id(role)} with login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password ${text(password)}`);
    }
    there = await makeDatabase(server.query, name, own ? role : "");
    if (own) {
      // Anyone who can sign in may open any database until this is taken away. A superuser and an owner still can.
      for (const { datname } of await server.query("select datname from pg_database")) await server.query(`revoke connect, temporary on database ${id(datname)} from public`);
    }
  } finally {
    await server.end();
  }
  if (!own) return there;

  const database = await connect(at(adminUrl, name));
  try {
    const others = await database.query(
      `select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p') and n.nspname <> 'information_schema' and n.nspname not like 'pg\\_%' and pg_get_userbyid(c.relowner) <> ${text(role)}`,
    );
    // A table's indexes and sequences go with it.
    for (const { schema, name: table } of others) await database.query(`alter table ${id(schema)}.${id(table)} owner to ${id(role)}`);
  } finally {
    await database.end();
  }
  return there;
}

async function connect(connectionString) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  return { query: async (sql) => (await client.query(sql)).rows, end: () => client.end() };
}

if (import.meta.main) {
  const { DATABASE_URL: databaseUrl = "", ADMIN_DATABASE_URL: adminUrl } = process.env;
  const there = await ensureDatabase({ databaseUrl, adminUrl, connect });
  process.stdout.write(`[database] ${there ? "is there" : "made"}${adminUrl ? ", with a role of its own" : ""}\n`);
}
