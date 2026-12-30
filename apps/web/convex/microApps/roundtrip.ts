import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { createAppRecords, removeApp } from "./apps";
import { repoPrefix } from "./builder";
import { requireMicroApps } from "./flag";
import { providersFromEnv } from "./providers";
import { decryptedSpace } from "./secrets";
import { startRelease } from "./releases";

// The round trip (apps/agents/flue/scripts/apps-roundtrip.ts): an app made,
// published, opened at its address, deleted, and checked to have left
// nothing behind at Fly.io, Neon or Tigris. Internal functions only, so
// only someone holding the deployment's admin key (`npx convex run`) can
// call them; each goes through the same code the product uses.

/** A workspace with Apps and one of its people allowed to create apps, from an app that already exists. */
export const defaults = internalQuery({
  args: {},
  handler: async (ctx): Promise<{ organizationId: Id<"organizations">; userId: Id<"users"> } | null> => {
    const app = (await ctx.db.query("microApps").order("desc").take(50)).find((a) => a.status !== "deleted");
    return app ? { organizationId: app.organizationId, userId: app.createdBy } : null;
  },
});

export const create = internalMutation({
  args: { organizationId: v.id("organizations"), userId: v.id("users"), name: v.string() },
  handler: async (ctx, { organizationId, userId, name }) => {
    requireMicroApps(organizationId);
    return await createAppRecords(ctx, { organizationId, userId, name });
  },
});

/** Where the app stands, for the script to wait on. */
export const state = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get(appId);
    if (!app) return null;
    const release = await ctx.db
      .query("microAppReleases")
      .withIndex("by_app_number", (q) => q.eq("appId", appId))
      .order("desc")
      .first();
    const secret = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) => q.eq("appId", appId))
      .first();
    return {
      status: app.status,
      slug: app.slug,
      sessionId: app.sessionId ?? null,
      provisioned: Boolean(app.infra),
      provisionError: app.provisionError ?? null,
      teardownError: app.teardownError ?? null,
      tornDown: app.tornDownAt !== undefined,
      flyApp: app.infra?.machine.appName ?? null,
      projectId: app.infra?.database.projectId ?? null,
      repoKey: app.repo.key || null,
      release: release ? { status: release.status, error: release.error ?? null } : null,
      secretsLeft: secret !== null,
    };
  },
});

export const publish = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted") throw new ConvexError("App not found");
    return await startRelease(ctx, app, app.createdBy);
  },
});

export const remove = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted") throw new ConvexError("App not found");
    await removeApp(ctx, app);
    return null;
  },
});

/** What is still there at the vendors: empty when the app left nothing behind. */
export const leftovers = internalAction({
  args: { appId: v.id("microApps"), flyApp: v.string(), projectId: v.string(), repoKey: v.optional(v.string()) },
  handler: async (_ctx, { appId, flyApp, projectId, repoKey }): Promise<string[]> => {
    const providers = providersFromEnv();
    const found: string[] = [];
    if (await providers.machines.exists({ appName: flyApp })) found.push(`Fly app ${flyApp}`);
    if (await providers.databases.exists({ projectId })) found.push(`Neon project ${projectId}`);
    found.push(...(await providers.files.leftovers({ appId, platformKeys: repoKey ? [repoKey] : [] })));
    found.push(...(await providers.files.listPlatformObjects({ prefix: repoPrefix(appId) })).map((key) => `platform object ${key}`));
    return found;
  },
});

/**
 * One SQL statement on a Neon database over HTTPS (Neon's own /sql
 * endpoint, which its serverless driver uses): Convex functions cannot open
 * a Postgres connection. Rows come back as objects.
 */
async function sql(connection: string, query: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
  const host = new URL(connection).hostname;
  const endpoint = `https://${host.replace(/^[^.]+\./, "api.")}/sql`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Neon-Connection-String": connection, "Content-Type": "application/json" },
    body: JSON.stringify({ query, params }),
  });
  const body = (await res.json().catch(() => null)) as { rows?: Record<string, unknown>[]; message?: string } | null;
  if (!res.ok) throw new Error(`SQL failed (HTTP ${res.status}): ${body?.message ?? "no answer"}`);
  return body?.rows ?? [];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A restore from backup, done for real on a live app: a
 * record written, the moment noted, a second record written, the live
 * database restored to that moment the way a failed release restores it
 * (providers.databases.resetBranch), and the records read back. The first
 * must be there and the second gone. Uses the starter's `notes` table.
 */
export const restoreCheck = internalAction({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<{ kept: boolean; undone: boolean; restoreMs: number }> => {
    const app: Doc<"microApps"> | null = await ctx.runQuery(internal.microApps.roundtrip.appRow, { appId });
    if (!app?.infra) throw new Error("The app is not set up");
    const { projectId, liveBranchId } = app.infra.database;
    const env = await decryptedSpace(ctx, app, "live");
    const db = env.DATABASE_URL;
    if (!db) throw new Error("The live space has no DATABASE_URL");
    const mark = `roundtrip-${Date.now()}`;
    await sql(db, "insert into notes (body, author_id) values ($1, 'roundtrip')", [`${mark}-before`]);
    // Neon keeps its history by the second: some room either side of the mark.
    await sleep(3000);
    const restoreTo = Date.now();
    await sleep(3000);
    await sql(db, "insert into notes (body, author_id) values ($1, 'roundtrip')", [`${mark}-after`]);
    const started = Date.now();
    await providersFromEnv().databases.resetBranch({ projectId, branchId: liveBranchId, toTimestamp: restoreTo });
    const restoreMs = Date.now() - started;
    const rows = await sql(db, "select body from notes where body like $1", [`${mark}-%`]);
    const bodies = rows.map((row) => String(row.body));
    return { kept: bodies.includes(`${mark}-before`), undone: !bodies.includes(`${mark}-after`), restoreMs };
  },
});

export const appRow = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => await ctx.db.get(appId),
});
