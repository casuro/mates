import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "bun:test";
import * as organizations from "../apps/web/convex/core/organizations/utils.ts";

class MemoryDb {
  constructor(rows) {
    this.rows = Object.fromEntries(
      Object.entries(rows).map(([table, values]) => [table, values.map((row) => ({ ...row }))]),
    );
  }

  async get(id) {
    return Object.values(this.rows).flat().find((row) => row._id === id) ?? null;
  }

  // Convex's normalizeId: the id when it is one of this table's, else null.
  normalizeId(table, id) {
    return (this.rows[table] ?? []).some((row) => row._id === id) ? id : null;
  }

  query(table) {
    let filters = [];
    const result = () => (this.rows[table] ?? []).filter((row) =>
      filters.every(([field, value]) => row[field] === value));
    const terminal = {
      first: async () => result()[0] ?? null,
      unique: async () => result()[0] ?? null,
      collect: async () => result(),
    };
    return {
      ...terminal,
      withIndex: (_name, build) => {
        const q = { eq: (field, value) => (filters.push([field, value]), q) };
        build(q);
        return terminal;
      },
    };
  }
}

const owner = { _id: "users:owner", clerkId: "clerk-owner", email: "owner@example.com" };
const attacker = { _id: "users:attacker", clerkId: "clerk-attacker", email: "attacker@example.com" };
const own = { _id: "organizations:own", name: "Owner" };
const team = { _id: "organizations:team", name: "Team" };

function context(subject = owner.clerkId) {
  return {
    auth: { getUserIdentity: async () => subject ? { subject } : null },
    db: new MemoryDb({
      users: [owner, attacker],
      organizations: [own, team],
      memberships: [
        { _id: "memberships:own", orgId: own._id, userId: owner._id, role: "owner", status: "active" },
        { _id: "memberships:team", orgId: team._id, userId: owner._id, role: "owner", status: "active" },
        { _id: "memberships:left", orgId: own._id, userId: attacker._id, role: "member", status: "disabled" },
      ],
    }),
  };
}

test("account listing derives the user from auth and includes every organization they belong to", async () => {
  expect(await organizations.listForUser._handler(context(), { userId: owner._id })).toEqual([own, team]);
  await expect(
    organizations.listForUser._handler(context(attacker.clerkId), { userId: owner._id }),
  ).rejects.toThrow("authenticated user");
});

test("selected account requires an active membership", async () => {
  expect(organizations.getSelectedAccount).toBeDefined();
  expect(
    await organizations.getSelectedAccount._handler(context(), { accountId: own._id }),
  ).toEqual(own);
  expect(
    await organizations.getSelectedAccount._handler(context(), { accountId: team._id }),
  ).toEqual(team);
  expect(
    await organizations.getSelectedAccount._handler(context(attacker.clerkId), { accountId: own._id }),
  ).toBeNull();
  expect(
    await organizations.getSelectedAccount._handler(context(null), { accountId: team._id }),
  ).toBeNull();
});

test("a stale or malformed account cookie reads as no selection instead of throwing", async () => {
  expect(
    await organizations.getSelectedAccount._handler(context(), { accountId: "organizations:preview" }),
  ).toBeNull();
  expect(await organizations.getSelectedAccount._handler(context(), { accountId: "" })).toBeNull();
});

// Every port of a host shares its cookies, so the cookie can name another
// server's account. An id of another table given to a query that wants an
// organization's takes the whole page down.
test("the raw cookie is read only where the server is asked whether it is good", () => {
  const src = new URL("../apps/web/src/", import.meta.url);
  const reads = (names) => readdirSync(src, { recursive: true })
    .filter((file) => /\.tsx?$/.test(file) && names.test(readFileSync(new URL(file, src), "utf8")))
    .sort();
  expect(reads(/\buseCurrentOrgId\b/)).toEqual(["components/account-provider.tsx", "components/auth/account-onboarding.tsx", "hooks/useCurrentOrg.ts"]);
  expect(reads(/\bgetCurrentOrgIdFromCookie\b/)).toEqual(["components/auth/AutoOrgSelector.tsx", "hooks/useCurrentOrg.ts", "lib/org-cookie.ts"]);
  // Once per page: a second use sends the same sync at the same moment.
  expect(reads(/\buseUserSync\(/)).toEqual(["components/authenticated-wrapper.tsx", "hooks/useUserSync.ts"]);
});
