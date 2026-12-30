import { expect, test } from "bun:test";
import { createActivity, pageOf } from "../apps/desktop/electron/activity.cjs";

const rows = (name, count, step, from = 0) => Array.from({ length: count }, (_, i) => ({ id: `${name}${String(i).padStart(3, "0")}`, at: 10_000 - from - i * step }));
const home = (list, size = 7) => ({ get: (cursor) => pageOf(list, cursor, size) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function all(activity) {
  const out = []; let cursor, pages = 0;
  do { const page = await activity.get(cursor); out.push(...page.rows); cursor = page.cursor; pages++; } while (cursor);
  return { out, pages };
}

test("two lists are read as one, page by page, with nothing twice or missing", async () => {
  const mac = rows("m", 50, 3), cloud = rows("c", 45, 5, 1), activity = createActivity({ homes: () => ({ mac: home(mac), cloud: home(cloud) }), on() {} });
  const { out, pages } = await all(activity);
  expect(pages).toBe(4);
  expect(new Set(out.map((r) => r.id)).size).toBe(95);
  expect(out.map((r) => r.at)).toEqual(out.map((r) => r.at).sort((a, b) => b - a));
});

test("a page asked for twice is the same, and one that ends evenly has no empty page after it", async () => {
  const activity = createActivity({ homes: () => ({ mac: home(rows("m", 60, 1)), cloud: null }), on() {} });
  const { cursor } = await activity.get(), second = await activity.get(cursor);
  expect((await activity.get(cursor)).rows).toEqual(second.rows);
  expect(second).toMatchObject({ cursor: null });
  expect(second.rows.length).toBe(30);
});

test("rows of the same moment are told apart", () => {
  const same = ["a", "b", "c", "d"].map((id) => ({ id, at: 1 })), one = pageOf(same, undefined, 2);
  expect([...one.rows, ...pageOf(same, one.cursor, 2).rows].map((r) => r.id)).toEqual(["d", "c", "b", "a"]);
});

test("a slow cloud holds nothing up: its rows come as news, once", async () => {
  let news = 0;
  const mac = home(rows("m", 2, 1)), cloud = { get: async () => { await wait(40); return { rows: rows("c", 1, 1), cursor: null }; } };
  const activity = createActivity({ homes: () => ({ mac, cloud }), on: () => news++, patience: 10 });
  expect((await activity.get()).rows.length).toBe(2);
  await wait(60);
  expect(news).toBe(1);
  expect((await activity.get()).rows.length).toBe(3); // as last said, while it is asked again
  await wait(60);
  expect(news).toBe(1);
});

test("a cloud that fails leaves this Mac's rows, and what it said does not outlive its person", async () => {
  let fails = false;
  const cloud = { get: async () => { if (fails) throw new Error("Out of reach."); return { rows: rows("c", 1, 1), cursor: null }; } };
  const activity = createActivity({ homes: () => ({ mac: home(rows("m", 2, 1)), cloud }), on() {} });
  expect((await activity.get()).rows.length).toBe(3);
  fails = true;
  expect((await activity.get()).rows.length).toBe(3);
  activity.forget();
  expect((await activity.get()).rows.length).toBe(2);
});
