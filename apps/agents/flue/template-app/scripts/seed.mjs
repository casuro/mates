// The preview's sample data: `bun run db:seed`. Safe to run again. Replace
// the example with the app's own records (AGENTS.md, "Sample data").
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });

// Whoever is watching the preview, so their own screens have something.
let me = null;
try {
  me = JSON.parse(process.env.CASURO_DEV_VISITOR ?? "null");
} catch {
  me = null;
}

try {
  await sql`delete from notes where author_id like 'seed_%'`;
  await sql`insert into notes (body, author_id, author_name) values ('The database, the gateway and a server action all work.', 'seed_casuro', 'Mates')`;
  if (me?.id && !String(me.id).startsWith("seed_")) {
    await sql`delete from notes where author_id = ${me.id} and body = 'Your first note.'`;
    await sql`insert into notes (body, author_id, author_name) values ('Your first note.', ${me.id}, ${me.name ?? me.email ?? null})`;
  }
  console.log("Seeded.");
} finally {
  await sql.end();
}
