import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { LEASE_MS, acquire, release } from "../apps/web/convex/mates/siteLeases.ts";
import { pageUrl, siteOf } from "../apps/agents/flue/src/sandboxes/site-lease.ts";
import { backend } from "./events-reads-db.mjs";

// One mate per site at a time on a person's computer: a short lease on the
// site's eTLD+1, renewed by each action, given up on a move to another
// site or at the end of the turn, and lapsing on its own.

const SECRET = "test-secret";
const KEY = "org1:user1";
let saved;
beforeAll(() => {
  saved = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = SECRET;
  setSystemTime(new Date("2026-10-21T10:00:00Z"));
});
afterAll(() => {
  setSystemTime();
  if (saved === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = saved;
});

function world() {
  const db = backend({ mateSiteLeases: [] });
  const ctx = () => db.execution();
  const take = (mateId, domain) => acquire._handler(ctx(), { workspaceKey: KEY, mateId, domain, secret: SECRET });
  return { db, ctx, take };
}

const T0 = Date.parse("2026-10-21T10:00:00Z");
const at = (ms) => setSystemTime(new Date(T0 + ms));

test("a site is one mate's at a time, and its holder renews it", async () => {
  at(0);
  const { db, take } = world();
  expect(await take("mateA", "github.com")).toMatchObject({ ok: true, until: T0 + LEASE_MS });
  expect(await take("mateB", "github.com")).toMatchObject({ ok: false });
  at(60_000);
  expect(await take("mateA", "github.com")).toMatchObject({ ok: true, until: T0 + 60_000 + LEASE_MS });
  expect(db.tables.mateSiteLeases).toHaveLength(1);
  // Another site is free to the second mate meanwhile.
  expect(await take("mateB", "google.com")).toMatchObject({ ok: true });
});

test("a lease nobody renews lapses", async () => {
  at(0);
  const { db, take } = world();
  await take("mateA", "github.com");
  at(LEASE_MS + 1);
  expect(await take("mateB", "github.com")).toMatchObject({ ok: true });
  expect(db.tables.mateSiteLeases.map((l) => l.mateId)).toEqual(["mateB"]);
});

test("moving to another site gives the old one up, and so does the end of the turn", async () => {
  at(0);
  const { db, ctx, take } = world();
  await take("mateA", "github.com");
  await take("mateA", "google.com");
  expect(await take("mateB", "github.com")).toMatchObject({ ok: true });
  expect(await release._handler(ctx(), { workspaceKey: KEY, mateId: "mateA", secret: SECRET })).toBe(1);
  expect(await take("mateB", "google.com")).toMatchObject({ ok: true });
  expect(db.tables.mateSiteLeases.map((l) => l.domain).sort()).toEqual(["google.com"]);
  await expect(release._handler(ctx(), { workspaceKey: KEY, mateId: "mateA", secret: "wrong" })).rejects.toThrow(/secret/);
});

test("leases are per computer: another owner's mates are not held up", async () => {
  at(0);
  const { ctx, take } = world();
  await take("mateA", "github.com");
  expect(
    await acquire._handler(ctx(), { workspaceKey: "org1:user2", mateId: "mateC", domain: "github.com", secret: SECRET }),
  ).toMatchObject({ ok: true });
});

test("the site is the registrable domain of the page", () => {
  expect(siteOf("https://mail.google.com/mail/u/0")).toBe("google.com");
  expect(siteOf("github.com/casuro")).toBe("github.com");
  expect(siteOf("https://www.bbc.co.uk/news")).toBe("bbc.co.uk");
  expect(siteOf("about:blank")).toBeNull();
  expect(pageUrl("page: Inbox · Gmail · https://mail.google.com/mail/u/0 · scroll 0/1200\nr1 button \"Compose\"")).toBe(
    "https://mail.google.com/mail/u/0",
  );
  expect(pageUrl("0: Inbox - https://mail.google.com")).toBeNull();
});
