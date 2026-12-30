import { pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

// The app's data model. Every table lives here; after a change, run
// `bun run db:generate` to write the migration into drizzle/.
// `notes` is an example to show the shape; replace it with the app's own tables.
export const notes = pgTable("notes", {
  id: serial("id").primaryKey(),
  body: text("body").notNull(),
  // The Mates visitor id (Visitor.id) of whoever wrote it.
  authorId: text("author_id").notNull(),
  authorName: text("author_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Note = typeof notes.$inferSelect;
export type NewNote = typeof notes.$inferInsert;
