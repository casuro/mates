import { AsyncLocalStorage } from "node:async_hooks";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";

// An in-memory Convex for the Apps platform tests: tables with the index
// operators the platform uses (eq, order, first, unique, take, paginate),
// a signed-in identity that can be changed between calls, scheduled
// functions kept in a list to run by hand, and actions whose runQuery and
// runMutation call the real handlers. Mutations run through runMutation
// one at a time, as Convex's serializable transactions make them appear,
// so actions started together can race only where real ones could.
// Unlike Convex it does not refuse .collect(), so the platform's code is
// also read for that by hand.

const compare = (a, b) => {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  return a < b ? -1 : 1;
};

export function backend(seed = {}) {
  const tables = {};
  const byId = new Map();
  const scheduled = [];
  let clock = 1;
  let nextId = 0;
  let identity = null;

  const add = (table, value) => {
    const row = { _id: `${table}:n${++nextId}`, _creationTime: clock++, ...value };
    (tables[table] ??= []).push(row);
    byId.set(row._id, row);
    return row;
  };
  for (const [table, rows] of Object.entries(seed)) for (const row of rows) add(table, row);

  const auth = { getUserIdentity: async () => identity };

  const query = (table) => {
    const tests = [];
    const fields = [];
    let direction = 1;
    const bound = (field, value, test) => {
      if (!fields.includes(field)) fields.push(field);
      tests.push((row) => test(compare(row[field], value)));
      return range;
    };
    const range = {
      eq: (field, value) => bound(field, value, (c) => c === 0),
      gt: (field, value) => bound(field, value, (c) => c > 0),
      gte: (field, value) => bound(field, value, (c) => c >= 0),
      lt: (field, value) => bound(field, value, (c) => c < 0),
      lte: (field, value) => bound(field, value, (c) => c <= 0),
    };
    const matching = () =>
      (tables[table] ?? [])
        .filter((row) => tests.every((test) => test(row)))
        .sort((a, b) => {
          for (const field of [...fields, "_creationTime"]) {
            const c = compare(a[field], b[field]);
            if (c) return c * direction;
          }
          return 0;
        });
    const api = {
      withIndex: (_name, build) => (build?.(range), api),
      // One comparison of a field, which is all the platform filters by here.
      filter: (build) => (tests.push(build({ field: (name) => name, lt: (name, value) => (row) => compare(row[name], value) < 0 })), api),
      order: (dir) => ((direction = dir === "desc" ? -1 : 1), api),
      collect: async () => matching(),
      take: async (n) => matching().slice(0, n),
      first: async () => matching()[0] ?? null,
      unique: async () => {
        const rows = matching();
        if (rows.length > 1) throw new Error(`unique() matched ${rows.length} rows in ${table}`);
        return rows[0] ?? null;
      },
      paginate: async ({ numItems, cursor }) => {
        const rows = matching();
        const start = cursor ? Number(cursor) : 0;
        const end = start + numItems;
        return { page: rows.slice(start, end), isDone: end >= rows.length, continueCursor: String(end) };
      },
    };
    return api;
  };

  const db = {
    get: async (id) => byId.get(id) ?? null,
    // Uploaded files' rows (_storage), as a test adds them.
    system: { get: async (id) => byId.get(id) ?? null },
    normalizeId: (table, id) => (typeof id === "string" && id.startsWith(`${table}:`) && byId.has(id) ? id : null),
    insert: async (table, value) => add(table, value)._id,
    patch: async (id, value) => {
      const row = byId.get(id);
      if (!row) throw new Error(`Missing row: ${id}`);
      for (const [k, v] of Object.entries(value)) {
        if (v === undefined) delete row[k];
        else row[k] = v;
      }
    },
    replace: async (id, value) => {
      const row = byId.get(id);
      if (!row) throw new Error(`Missing row: ${id}`);
      for (const k of Object.keys(row)) if (k !== "_id" && k !== "_creationTime") delete row[k];
      Object.assign(row, value);
    },
    delete: async (id) => {
      const row = byId.get(id);
      if (!row) return;
      byId.delete(id);
      const list = tables[id.split(":")[0]];
      list.splice(list.indexOf(row), 1);
    },
    query,
  };

  const name = (fn) => (typeof fn === "string" ? fn : getFunctionName(fn));
  const handlerOf = async (fn) => {
    const [path, exported] = name(fn).split(":");
    const functions = await import(`../apps/web/convex/${path}.ts`);
    return functions[exported]._handler;
  };

  // Each scheduled call's delay, for the tests of when things run
  // (delayOf); kept beside the entry so entries compare as { name, args }.
  const delays = new WeakMap();
  const scheduler = {
    runAfter: async (delay, fn, args) => {
      const entry = { name: name(fn), args };
      delays.set(entry, delay);
      scheduled.push(entry);
    },
  };
  const storage = { generateUploadUrl: async () => "https://files.test/upload" };
  const ctx = { db, auth, scheduler, storage };
  const run = async (fn, args) => (await handlerOf(fn))(ctx, args);
  // One mutation at a time; one called from inside a mutation runs at once.
  const inMutation = new AsyncLocalStorage();
  let queue = Promise.resolve();
  const runMutation = (fn, args) => {
    if (inMutation.getStore()) return run(fn, args);
    const result = queue.then(() => inMutation.run(true, () => run(fn, args)));
    queue = result.catch(() => {});
    return result;
  };
  ctx.runQuery = run;
  ctx.runMutation = runMutation;
  ctx.runAction = run;

  /** Calls one exported handler, as the signed-in clerk id (or no one). */
  const call = async (fn, args, as = identity?.subject ?? null) => {
    const before = identity;
    identity = as ? { subject: as } : null;
    try {
      return await fn._handler(ctx, args);
    } finally {
      identity = before;
    }
  };

  /** Runs and removes the scheduled jobs whose names are given, until none is left. */
  const drain = async (names) => {
    let runs = 0;
    for (let i = 0; i < scheduled.length; ) {
      const job = scheduled[i];
      if (!names.includes(job.name)) {
        i++;
        continue;
      }
      scheduled.splice(i, 1);
      await run(job.name, job.args);
      runs++;
      i = 0;
    }
    return runs;
  };

  return {
    tables,
    add,
    ctx,
    call,
    drain,
    scheduled,
    delayOf: (entry) => delays.get(entry),
    rows: (table) => tables[table] ?? [],
    signIn: (clerkId) => {
      identity = clerkId ? { subject: clerkId } : null;
    },
  };
}
