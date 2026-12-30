import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";

// An in-memory Convex for the events-reads tests. What matters about it is
// the limit: every function execution (a query, a mutation, each query an
// action runs, each scheduled run) may read at most READ_LIMIT documents,
// as on Convex, so a reader that collects a long event stream fails here
// the way it fails in production.

export const READ_LIMIT = 4096;
export const READ_LIMIT_ERROR = "Too many reads in a single function execution (limit: 4096)";

const compare = (a, b) => {
  // Convex orders a missing field before every value.
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  return a < b ? -1 : 1;
};

/** `identity`: who asks, or a function that says it each time. `onWrite`: told each write of a function, before it. */
export function backend(seed = {}, { identity = null, onWrite = () => {}, storage = { delete: async () => {} } } = {}) {
  const tables = {};
  const byId = new Map();
  const scheduled = [];
  let clock = 1;
  let nextId = 0;

  const add = (table, value) => {
    const row = { _id: `${table}:n${++nextId}`, _creationTime: clock++, ...value };
    (tables[table] ??= []).push(row);
    byId.set(row._id, row);
    return row;
  };
  for (const [table, rows] of Object.entries(seed)) for (const row of rows) add(table, row);

  const auth = { getUserIdentity: async () => (typeof identity === "function" ? identity() : identity) };

  // One function execution, with its own read budget.
  function execution() {
    let reads = 0;
    const read = (row) => {
      if (++reads > READ_LIMIT) throw new Error(READ_LIMIT_ERROR);
      return row;
    };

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
      // `.filter`, row by row as Convex applies it: q.field, eq/neq/lt/lte/gt/gte, and/or/not.
      const value = (operand, row) => (operand && typeof operand === "object" && "field" in operand ? row[operand.field] : operand);
      const compareWith = (test) => (a, b) => (row) => test(compare(value(a, row), value(b, row)));
      const filters = {
        field: (field) => ({ field }),
        eq: compareWith((c) => c === 0),
        neq: compareWith((c) => c !== 0),
        lt: compareWith((c) => c < 0),
        lte: compareWith((c) => c <= 0),
        gt: compareWith((c) => c > 0),
        gte: compareWith((c) => c >= 0),
        and: (...all) => (row) => all.every((test) => test(row)),
        or: (...all) => (row) => all.some((test) => test(row)),
        not: (test) => (row) => !test(row),
      };
      const api = {
        withIndex: (_name, build) => (build?.(range), api),
        filter: (build) => (tests.push(build(filters)), api),
        order: (dir) => ((direction = dir === "desc" ? -1 : 1), api),
        collect: async () => matching().map(read),
        take: async (n) => matching().slice(0, n).map(read),
        first: async () => matching().slice(0, 1).map(read)[0] ?? null,
        // A page at a time, the cursor being how far in the last one ended.
        paginate: async ({ numItems, cursor }) => {
          const rows = matching();
          const start = cursor ? Number(cursor) : 0;
          const end = start + numItems;
          return { page: rows.slice(start, end).map(read), isDone: end >= rows.length, continueCursor: String(end) };
        },
        unique: async () => matching().slice(0, 2).map(read)[0] ?? null,
        // Row by row, as Convex streams a query: a reader that stops early
        // is charged only for what it took.
        async *[Symbol.asyncIterator]() {
          for (const row of matching()) yield read(row);
        },
      };
      return api;
    };

    const db = {
      get: async (id) => (byId.has(id) ? read(byId.get(id)) : null),
      // Ids here are "<table>:n<k>"; one from another table is not this table's.
      normalizeId: (table, id) => (typeof id === "string" && id.startsWith(`${table}:`) ? id : null),
      insert: async (table, value) => (onWrite("insert", { table, value }), add(table, value)._id),
      patch: async (id, value) => {
        const row = byId.get(id);
        onWrite("patch", { row, value });
        for (const [k, v] of Object.entries(value)) {
          if (v === undefined) delete row[k];
          else row[k] = v;
        }
      },
      delete: async (id) => {
        const row = byId.get(id);
        if (!row) return;
        onWrite("delete", { row });
        byId.delete(id);
        const list = tables[id.split(":")[0]];
        list.splice(list.indexOf(row), 1);
      },
      query,
    };
    // System tables (`_storage`) are seeded like any other table here.
    db.system = { get: db.get, query };
    const ctx = {
      db,
      auth,
      storage,
      scheduler: {
        runAfter: async (_delay, fn, args) => {
          scheduled.push({ name: getFunctionName(fn), args });
        },
        runAt: async (_timestamp, fn, args) => {
          scheduled.push({ name: getFunctionName(fn), args });
        },
      },
      // A function called from inside a query or mutation shares its budget.
      runQuery: (fn, args) => handlerOf(fn).then((handler) => handler(ctx, args)),
      runMutation: (fn, args) => handlerOf(fn).then((handler) => handler(ctx, args)),
    };
    return ctx;
  }

  const handlerOf = async (fn) => {
    const [path, name] = functionName(fn).split(":");
    const functions = await import(`../apps/web/convex/${path}.ts`);
    return functions[name]._handler;
  };
  const functionName = (fn) => (typeof fn === "string" ? fn : getFunctionName(fn));
  const run = async (fn, args) => (await handlerOf(fn))(execution(), args);

  // An action reads nothing itself: every query and mutation it runs is an
  // execution of its own.
  const action = {
    auth,
    storage,
    runQuery: run,
    runMutation: run,
    // An action it runs is an action too, with the same powers.
    runAction: async (fn, args) => (await handlerOf(fn))(action, args),
    scheduler: execution().scheduler,
  };

  // Runs the scheduled functions named in `names` until none is left, each
  // as its own execution; the rest (judging, mostly) are dropped.
  const drain = async (names) => {
    let runs = 0;
    while (scheduled.length) {
      const job = scheduled.shift();
      if (!names.includes(job.name)) continue;
      await run(job.name, job.args);
      runs++;
    }
    return runs;
  };

  return { tables, add, execution, action, scheduled, drain };
}

/** `count` stream rows for an instance: seq 1..count, a second apart. */
export function stream(instanceId, count, each = () => ({})) {
  return Array.from({ length: count }, (_, i) => ({
    instanceId,
    seq: i + 1,
    at: i * 1000,
    timestamp: 1_000_000 + i * 1000,
    actor: "app",
    action: "appeared",
    kind: "appear",
    payload: { text: `row ${i + 1}`, scheduled: true },
    ...each(i),
  }));
}
