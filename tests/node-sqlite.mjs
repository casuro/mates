import { Database } from "bun:sqlite";
import { mock } from "bun:test";

// Flue's Node runtime keeps its runs in node:sqlite, which bun does not have: bun's own SQLite in its place, with
// the few calls Flue makes. Imported by a test before it loads "@flue/runtime/node".
mock.module("node:sqlite", () => ({
  DatabaseSync: class {
    constructor(path) { this.db = new Database(path); }
    exec(sql) { this.db.exec(sql); }
    prepare(sql) { return this.db.prepare(sql); }
    close() { this.db.close(); }
  },
}));
