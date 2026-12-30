import "server-only";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

type Db = PostgresJsDatabase<typeof schema>;

// One client per server process, made on first use so that `next build`,
// which never queries, does not need DATABASE_URL. prepare: false because the
// connection goes through Neon's pooler, which does not keep prepared statements.
const globalForDb = globalThis as unknown as { casuroDb?: Db };

// idle_timeout (seconds): an idle machine is suspended with its memory kept
// and wakes hours later still holding its connections, which the database
// closed long ago. Fly suspends only after minutes without a request, so
// closing idle ones well before that leaves none to go stale.
const IDLE_SECONDS = 20;

function connect(): Db {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return drizzle(postgres(url, { max: 5, prepare: false, idle_timeout: IDLE_SECONDS }), { schema });
}

export function getDb(): Db {
  globalForDb.casuroDb ??= connect();
  return globalForDb.casuroDb;
}

// `db` can be imported and used as usual; it connects on the first query.
export const db = new Proxy({} as Db, {
  get(_target, property) {
    const real = getDb();
    const value = Reflect.get(real, property, real);
    return typeof value === "function" ? value.bind(real) : value;
  },
});

export { schema };
