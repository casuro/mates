import { defineConfig } from "drizzle-kit";

// Only `bun run db:generate` reads this, and generating needs no database:
// it compares src/db/schema.ts with the snapshots in drizzle/meta. Migrations
// are applied by scripts/migrate.mjs, not by drizzle-kit.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
