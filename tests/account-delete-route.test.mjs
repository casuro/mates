import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { createHmac } from "node:crypto";
import { backend } from "./events-reads-db.mjs";

// A Clerk application can sign people in to more than one service. Deleting
// an account here (POST /api/account/delete) deletes this service's data and
// leaves the Clerk login alone, or their other accounts would go with it.
// When the login really is deleted, Clerk's user.deleted webhook still
// cleans up here.

const clerk = { userId: "clerk-pat", deletedUsers: [] };
// Bun's module mocks last for the whole run, so this one also has
// currentUser, which this route does not use but a later test's does.
mock.module("@clerk/nextjs/server", () => ({
  currentUser: async () => null,
  auth: async () => ({ userId: clerk.userId, sessionId: clerk.userId ? "sess_1" : null }),
  clerkClient: async () => ({ users: { deleteUser: async (id) => void clerk.deletedUsers.push(id) } }),
}));

const convex = { calls: [], result: async () => null };
const PROXY = "../apps/web/src/lib/flue/proxy.ts"; // by its file: a stand-in for "@/..." could not be put back
const realProxy = { ...(await import(PROXY)) };
afterAll(() => mock.module(PROXY, () => realProxy)); // for the test files after this one
mock.module(PROXY, () => ({
  ...realProxy,
  convexAsCaller: async () =>
    clerk.userId
      ? { mutation: async (fn, args) => (convex.calls.push(args), await convex.result()) }
      : null,
}));

const { ConvexError } = await import("../apps/web/node_modules/convex/dist/esm/values/index.js");
const { POST } = await import("../apps/web/src/app/api/account/delete/route.ts");
const { registerClerkWebhookRoutes } = await import("../apps/web/convex/integrations/webhooks/clerkWebhook.js");

const reset = (fields = {}) => {
  clerk.userId = "clerk-pat";
  clerk.deletedUsers.splice(0);
  convex.calls.splice(0);
  convex.result = async () => null;
  Object.assign(clerk, fields);
};

test("deleting an account deletes this service's data and leaves the Clerk login", async () => {
  reset();
  const response = await POST();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(convex.calls).toEqual([{}]);
  expect(clerk.deletedUsers).toEqual([]);
});

test("asking again after a deletion answers ok, and still leaves the login", async () => {
  reset();
  convex.result = async () => {
    throw new ConvexError("User not found. Sync the signed-in user first.");
  };
  expect((await POST()).status).toBe(200);
  expect(clerk.deletedUsers).toEqual([]);
});

test("a refused deletion says why, and nothing else happens", async () => {
  reset();
  convex.result = async () => {
    throw new ConvexError("Your account has a paid plan. Cancel it before deleting your account.");
  };
  const response = await POST();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "Your account has a paid plan. Cancel it before deleting your account." });
  expect(clerk.deletedUsers).toEqual([]);
});

test("signed out, nothing is deleted", async () => {
  reset({ userId: null });
  expect((await POST()).status).toBe(401);
  expect(convex.calls).toEqual([]);
});

// --- A login deleted for real: Clerk's signed user.deleted webhook ---

const WEBHOOK_SECRET = `whsec_${Buffer.from("account-delete-route-test-secret").toString("base64")}`;
let savedSecret;
beforeAll(() => {
  savedSecret = process.env.CLERK_WEBHOOK_SECRET;
  process.env.CLERK_WEBHOOK_SECRET = WEBHOOK_SECRET;
});
afterAll(() => {
  if (savedSecret === undefined) delete process.env.CLERK_WEBHOOK_SECRET;
  else process.env.CLERK_WEBHOOK_SECRET = savedSecret;
});

function clerkEvent(type, data) {
  const body = JSON.stringify({ type, data });
  const id = "msg_1";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(WEBHOOK_SECRET.slice("whsec_".length), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return new Request("https://example.test/clerk/webhook", {
    method: "POST",
    body,
    headers: { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` },
  });
}

test("Clerk's user.deleted still deletes the person's data here", async () => {
  const b = backend({ users: [{ clerkId: "clerk-pat", email: "pat@example.test", firstName: "Pat", syncedAt: 1 }] });
  const userId = b.tables.users[0]._id;
  const org = b.add("organizations", { name: "Pat", plan: "start", memberCount: 1 });
  b.add("memberships", { orgId: org._id, userId, role: "owner", status: "active" });

  const routes = [];
  registerClerkWebhookRoutes({ route: (r) => routes.push(r) });
  const handler = routes.find((r) => r.method === "POST").handler._handler;
  const response = await handler(b.action, clerkEvent("user.deleted", { id: "clerk-pat", deleted: true }));
  expect(response.status).toBe(200);

  expect(b.tables.memberships).toEqual([]);
  const pat = b.tables.users[0];
  expect(pat.clerkId).toBeUndefined();
  expect(pat.firstName).toBeUndefined();
  expect(pat.deletedAt).toBeNumber();
  // The account's own rows go a batch at a time, from here.
  expect(b.scheduled.map((job) => job.name)).toContain("core/users/deletion:purgeStep");
});
