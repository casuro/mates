import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import {
  LEDGER_STALE_MS,
  RECONCILE_MAX_PAGES,
  RECONCILE_PAGE_SIZE,
  reconcileStale,
} from "../apps/web/convex/lib/ai/costLedger.ts";

// reconcileStale against an in-memory aiCostEvents. Every function execution
// (the cron's run and each page it schedules) gets its own read budget, as
// on Convex, and a page's cursor is the index key it ended on, as Convex's
// is, so rows the page closed do not shift the next page.

const READ_LIMIT = 4096;
const INDEX = ["status", "occurredAt", "_creationTime"];

const compare = (a, b) => {
  for (const field of INDEX) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
  }
  return 0;
};

function ledger(rows) {
  const table = rows.map((row, i) => ({ _id: `aiCostEvents:${i + 1}`, _creationTime: i + 1, ...row }));
  const byId = new Map(table.map((row) => [row._id, row]));
  const patches = new Map();
  const scheduled = [];
  const readsPerExecution = [];

  function execution() {
    let reads = 0;
    const read = (row) => {
      if (++reads > READ_LIMIT) throw new Error(`Too many reads in a single function execution (limit: ${READ_LIMIT})`);
      return row;
    };
    readsPerExecution.push(() => reads);
    const query = (name) => {
      expect(name).toBe("aiCostEvents");
      let matches = () => true;
      const api = {
        withIndex: (index, build) => {
          expect(index).toBe("by_status_time");
          const bounds = [];
          const range = {
            eq: (field, value) => (bounds.push((row) => row[field] === value), range),
            lte: (field, value) => (bounds.push((row) => row[field] <= value), range),
          };
          build(range);
          matches = (row) => bounds.every((bound) => bound(row));
          return api;
        },
        take: async (n) => table.filter(matches).sort(compare).slice(0, n).map(read),
        paginate: async ({ numItems, cursor }) => {
          const after = cursor ? JSON.parse(cursor) : null;
          const rest = table.filter(matches).sort(compare).filter((row) => !after || compare(row, after) > 0);
          const page = rest.slice(0, numItems).map(read);
          const last = page.at(-1);
          return {
            page,
            isDone: rest.length <= numItems,
            continueCursor: last ? JSON.stringify(Object.fromEntries(INDEX.map((f) => [f, last[f]]))) : cursor,
          };
        },
      };
      return api;
    };
    return {
      db: {
        query,
        patch: async (id, value) => {
          patches.set(id, (patches.get(id) ?? 0) + 1);
          Object.assign(byId.get(id), value);
        },
      },
      scheduler: {
        runAfter: async (_delay, fn, args) => scheduled.push({ name: getFunctionName(fn), args }),
      },
    };
  }

  const run = (args = {}) => reconcileStale._handler(execution(), args);
  // The next scheduled page, run as its own execution.
  const step = async () => {
    const job = scheduled.shift();
    expect(job.name).toBe("lib/ai/costLedger:reconcileStale");
    return await run(job.args);
  };
  const drain = async () => {
    let result;
    while (scheduled.length) result = await step();
    return result;
  };
  const maxReads = () => Math.max(...readsPerExecution.map((reads) => reads()));
  return { table, patches, scheduled, run, step, drain, maxReads };
}

const MINUTE = 60 * 1000;

function rowsAt(count, status, occurredAt, extra = {}) {
  return Array.from({ length: count }, (_, i) => ({
    status,
    occurredAt: occurredAt - i,
    recordedBy: "flue",
    siteKey: "mates.turn",
    costStatus: status === "attempted" ? "pending" : "provider_reported",
    ...extra,
  }));
}

let logs;
const originalLog = console.log;
beforeEach(() => {
  logs = [];
  console.log = (...args) => logs.push(args.join(" "));
});
afterEach(() => {
  console.log = originalLog;
});

describe("reconcileStale", () => {
  test("closes every stale row once, page by page, inside a function's read limit", async () => {
    const now = Date.now();
    const b = ledger([
      // A long settled history, more than one function may read.
      ...rowsAt(6000, "completed", now - 10 * 24 * 60 * MINUTE),
      ...rowsAt(450, "attempted", now - 3 * 24 * 60 * MINUTE),
      // Still in flight: younger than fifteen minutes.
      ...rowsAt(30, "attempted", now - 5 * MINUTE),
      ...rowsAt(60, "attempted", now - 2 * 60 * MINUTE),
    ]);

    const first = await b.run();
    expect(first).toMatchObject({ reconciled: RECONCILE_PAGE_SIZE, pages: 1, continued: true });
    expect(b.scheduled).toHaveLength(1);
    const last = await b.drain();

    // 510 stale rows: six pages.
    expect(last).toMatchObject({ reconciled: 510, pages: 6, continued: false, remaining: 0 });
    expect(b.scheduled).toHaveLength(0);
    expect(b.patches.size).toBe(510);
    expect([...b.patches.values()].every((count) => count === 1)).toBe(true);
    for (const row of b.table.filter((row) => b.patches.has(row._id))) {
      expect(row).toMatchObject({ status: "failed", costStatus: "unavailable", error: "Ledger settlement timed out" });
    }
    expect(b.table.filter((row) => row.status === "attempted")).toHaveLength(30);
    expect(b.table.filter((row) => row.status === "attempted").every((row) =>
      row.occurredAt > now - LEDGER_STALE_MS,
    )).toBe(true);
    expect(b.maxReads()).toBeLessThanOrEqual(RECONCILE_PAGE_SIZE);
    expect(logs).toEqual(["reconcileStale: reconciled 510 rows in 6 pages, 0 remaining"]);
  });

  test("stops at once when nothing is stale", async () => {
    const now = Date.now();
    const b = ledger([...rowsAt(5000, "completed", now - 60 * MINUTE), ...rowsAt(3, "attempted", now - MINUTE)]);
    expect(await b.run()).toMatchObject({ reconciled: 0, pages: 1, continued: false, remaining: 0 });
    expect(b.scheduled).toHaveLength(0);
    expect(b.patches.size).toBe(0);
    expect(b.maxReads()).toBe(0);
    expect(logs).toEqual(["reconcileStale: reconciled 0 rows in 1 pages, 0 remaining"]);
  });

  test("two overlapping runs, one of them cut short, close each row once", async () => {
    const now = Date.now();
    const b = ledger(rowsAt(730, "attempted", now - 60 * MINUTE));

    const runA = now;
    const runB = now + 1;
    await b.run({ startedAt: runA });
    await b.run({ startedAt: runB }); // starts while A is still going
    // Pages from both runs, interleaved; each is one transaction.
    for (let i = 0; i < 4; i++) await b.step();
    // Run A is lost (a crash or a deploy drops its next page); B carries on.
    const before = b.scheduled.length;
    b.scheduled.splice(b.scheduled.findIndex((job) => job.args.startedAt === runA), 1);
    expect(b.scheduled.length).toBe(before - 1);
    await b.drain();

    // Whatever is left is closed by the next cron run.
    await b.run();
    await b.drain();
    expect(b.table.every((row) => row.status === "failed")).toBe(true);
    expect(b.patches.size).toBe(730);
    expect([...b.patches.values()].every((count) => count === 1)).toBe(true);
  });

  test("leaves a backlog bigger than one run to the next run, and says how much", async () => {
    const now = Date.now();
    const backlog = RECONCILE_PAGE_SIZE * RECONCILE_MAX_PAGES + 150;
    const b = ledger(rowsAt(backlog, "attempted", now - 7 * 24 * 60 * MINUTE));

    await b.run();
    const capped = await b.drain();
    expect(capped).toMatchObject({
      reconciled: RECONCILE_PAGE_SIZE * RECONCILE_MAX_PAGES,
      pages: RECONCILE_MAX_PAGES,
      continued: false,
      remaining: 150,
    });
    expect(b.scheduled).toHaveLength(0);

    await b.run();
    expect(await b.drain()).toMatchObject({ reconciled: 150, pages: 2, continued: false, remaining: 0 });
    expect(b.table.every((row) => row.status === "failed")).toBe(true);
    expect([...b.patches.values()].every((count) => count === 1)).toBe(true);
    expect(logs).toEqual([
      `reconcileStale: reconciled ${RECONCILE_PAGE_SIZE * RECONCILE_MAX_PAGES} rows in ${RECONCILE_MAX_PAGES} pages, 150 remaining`,
      "reconcileStale: reconciled 150 rows in 2 pages, 0 remaining",
    ]);
  });
});
