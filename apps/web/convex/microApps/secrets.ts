import { ConvexError, v } from "convex/values";
import { action, internalAction, internalQuery, mutation, query } from "../_generated/server";
import { flueTarget } from "../mates/routines";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { lockLookup, sealForApp } from "../vault/keys";
import { decryptSecret } from "../lib/keycrypto";
import { toBase64 } from "../lib/sealedBox";
import { requireAppManager } from "./access";
import { keyProxyFromEnv } from "./keyLock";
import { PRODUCT_NAME } from "../lib/product";

// An app's variables: the platform's, made
// when the app is, and the owner's, typed into the app's Secrets panel. Each
// space has its own set. Values are encrypted at rest and never leave
// Convex through a query; only the machine (live) and the builder's sandbox
// (preview) receive them, through actions guarded by the server secret.

export type Space = "live" | "preview";
export const space = v.union(v.literal("live"), v.literal("preview"));

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const MAX_VALUE = 32 * 1024;
const MAX_ROWS = 200;

/**
 * Kept for the platform. The Fly deploy token is one of these but is never
 * given to the app (DEPLOY_ONLY): it is for the release job and Convex.
 */
export const FLY_DEPLOY_TOKEN = "FLY_DEPLOY_TOKEN";
export const PLATFORM_NAMES: ReadonlySet<string> = new Set([
  "DATABASE_URL",
  "CASURO_APP_ID",
  "CASURO_APP_TOKEN",
  "CASURO_PLATFORM_URL",
  "CASURO_GATEWAY_SECRET",
  "CASURO_SPACE",
  "CASURO_APP_ORIGIN",
  "CASURO_DEV_VISITOR",
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_PREFIX",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  // No longer set (Tigris keys need no session token), but the starter
  // still reads it, so an owner secret of that name would change how the
  // app signs its file URLs.
  "S3_SESSION_TOKEN",
  // The key proxy's address on a published app's machine (./keyLock.ts).
  "CASURO_KEY_PROXY",
  FLY_DEPLOY_TOKEN,
]);
const DEPLOY_ONLY: ReadonlySet<string> = new Set([FLY_DEPLOY_TOKEN]);

/** Owner names the platform would refuse: malformed, or one of ours. */
export function ownerSecretNameProblem(name: string): string | null {
  if (!NAME.test(name)) return "A secret's name is capital letters, digits and _, starting with a letter, at most 64";
  if (PLATFORM_NAMES.has(name) || name.startsWith("CASURO_")) return `${name} is set by ${PRODUCT_NAME}`;
  return null;
}

/** Inserts or replaces one secret row. The caller has already encrypted the value. */
export async function putSecret(
  ctx: MutationCtx,
  row: {
    appId: Id<"microApps">;
    space: Space;
    name: string;
    cipher: string;
    source: "platform" | "owner";
    sentTo?: string | null;
    updatedBy?: Id<"users">;
  }
): Promise<void> {
  const existing = await ctx.db
    .query("microAppSecrets")
    .withIndex("by_app_space_name", (q) => q.eq("appId", row.appId).eq("space", row.space).eq("name", row.name))
    .unique();
  const value = { ...row, updatedAt: Date.now() };
  if (existing) await ctx.db.patch(existing._id, value);
  else await ctx.db.insert("microAppSecrets", value);
}

// ---------------------------------------------------------------------------
// Where a key may go
//
// Each saved version says in casuro.json which host each key is sent to, and
// a version is written by the builder, which reads pages and mail it cannot
// trust. So the host the owner agreed to is kept with the key (`sentTo`),
// and while the app's newest version names another one, or none, the key is
// held: neither the preview nor the published app gets it until the owner
// says yes in Secrets or types it again. A key they gave the app itself (no
// host) may be narrowed to one host without asking, and is held to that.

/** The host a version sends a key to, or null when the app would hold it itself. */
const hostOf = (needed: NeededSecret[] | undefined, name: string) => needed?.find((s) => s.name === name)?.host ?? null;

/** Whether an owner's key waits for their yes to where the app now sends it. */
export function isHeld(row: Pick<Doc<"microAppSecrets">, "name" | "source" | "sentTo">, needed: NeededSecret[] | undefined): boolean {
  return row.source === "owner" && typeof row.sentTo === "string" && row.sentTo !== hostOf(needed, row.name);
}

/** Before a version's `next` replaces what the app says: each key keeps the host it was given for. */
export async function keepHosts(ctx: MutationCtx, app: Doc<"microApps">, next: NeededSecret[]): Promise<void> {
  const rows = await ctx.db
    .query("microAppSecrets")
    .withIndex("by_app_space_name", (q) => q.eq("appId", app._id))
    .take(MAX_ROWS * 2);
  for (const row of rows) {
    if (row.source !== "owner") continue;
    const given = row.sentTo === undefined ? hostOf(app.neededSecrets, row.name) : row.sentTo;
    const sentTo = given ?? hostOf(next, row.name);
    if (sentTo !== row.sentTo) await ctx.db.patch(row._id, { sentTo });
  }
}

/** The owner agreed to `shown`: refused when the app sends the key elsewhere by now. */
function requireShown(app: Doc<"microApps">, name: string, shown: string | null): void {
  const host = hostOf(app.neededSecrets, name);
  if (host !== shown) throw new ConvexError(host ? `${name} is now sent to ${host}. Check it and try again` : `The app now holds ${name} itself. Check it and try again`);
}

/** The encrypted rows of one space, for actions that decrypt them. */
export const ciphers = internalQuery({
  args: { appId: v.id("microApps"), space },
  handler: async (ctx, { appId, space }) => {
    const rows = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) => q.eq("appId", appId).eq("space", space))
      .take(MAX_ROWS);
    return rows.map(({ name, cipher, source, sentTo }) => ({ name, cipher, source, sentTo }));
  },
});

type SealedRow = Pick<Doc<"microAppSecrets">, "name" | "cipher" | "source" | "sentTo">;

async function openRows(ctx: Pick<ActionCtx, "runQuery">, app: Doc<"microApps">, which: Space): Promise<SealedRow[]> {
  const rows: SealedRow[] = await ctx.runQuery(internal.microApps.secrets.ciphers, { appId: app._id, space: which });
  return rows.filter((row) => !isHeld(row, app.neededSecrets));
}

/**
 * A space's variables, decrypted: what the app's machine or sandbox gets,
 * without the keys that are held (isHeld).
 * Without `includeDeployOnly` the Fly deploy token is left out, as it must
 * be for anything the app's code can read.
 */
export async function decryptedSpace(
  ctx: Pick<ActionCtx, "runQuery">,
  app: Doc<"microApps">,
  which: Space,
  { includeDeployOnly = false }: { includeDeployOnly?: boolean } = {}
): Promise<Record<string, string>> {
  const rows = await openRows(ctx, app, which);
  const lookup = lockLookup(ctx);
  const env: Record<string, string> = {};
  // Platform values last, so an owner row could never shadow one of ours.
  const ordered = [...rows.filter((r) => r.source === "owner"), ...rows.filter((r) => r.source === "platform")];
  for (const row of ordered) {
    if (!includeDeployOnly && DEPLOY_ONLY.has(row.name)) continue;
    env[row.name] = await decryptSecret(row.cipher, lookup);
  }
  return env;
}

/** The names of a space's owner secrets (not the platform's, and none that is held). */
export async function ownerSecretNames(
  ctx: Pick<ActionCtx, "runQuery">,
  app: Doc<"microApps">,
  which: Space,
): Promise<Set<string>> {
  const rows = await openRows(ctx, app, which);
  return new Set(rows.filter((r) => r.source === "owner").map((r) => r.name));
}

// ---------------------------------------------------------------------------
// The owner's side: names in the list, a value only when one is asked for.

export const listSecrets = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const { app } = await requireAppManager(ctx, appId);
    const rows = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) => q.eq("appId", appId))
      .take(MAX_ROWS * 2);
    return rows
      .filter((r) => !DEPLOY_ONLY.has(r.name))
      .map((r) => ({ name: r.name, space: r.space, source: r.source, updatedAt: r.updatedAt, ...(isHeld(r, app.neededSecrets) ? { held: true } : {}) }));
  },
});

/** One owner value's sealed row, for the person managing the app; never a platform value. */
export const ownerCipher = internalQuery({
  args: { appId: v.id("microApps"), space, name: v.string() },
  handler: async (ctx, { appId, space, name }) => {
    await requireAppManager(ctx, appId);
    const row = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) => q.eq("appId", appId).eq("space", space).eq("name", name))
      .unique();
    if (!row || row.source !== "owner") throw new ConvexError("No such secret");
    return row.cipher;
  },
});

/**
 * An owner's saved value, shown back to whoever manages the app when they
 * ask for it (the eye in Secrets): they typed it and may replace it, so it
 * is theirs to read. Only on request, one at a time; the list query still
 * carries names only. Casuro's own values are never revealed.
 */
export const revealSecret = action({
  args: { appId: v.id("microApps"), space, name: v.string() },
  handler: async (ctx, args): Promise<string> => {
    const cipher: string = await ctx.runQuery(internal.microApps.secrets.ownerCipher, args);
    return await decryptSecret(cipher, lockLookup(ctx));
  },
});

/** Whether a published app's routed keys are locked here (a key proxy is set up), for Secrets. */
export const liveKeysLocked = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    await requireAppManager(ctx, appId);
    return keyProxyFromEnv() !== null;
  },
});

export const setSecret = mutation({
  // `sentTo`: the host the page showed beside the field (null: none); absent from an older app.
  args: { appId: v.id("microApps"), space, name: v.string(), value: v.string(), sentTo: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { appId, space, name, value, sentTo }) => {
    const { app, user } = await requireAppManager(ctx, appId);
    const problem = ownerSecretNameProblem(name);
    if (problem) throw new ConvexError(problem);
    if (value.length === 0) throw new ConvexError("A secret needs a value");
    if (value.length > MAX_VALUE) throw new ConvexError("That value is too long");
    if (sentTo !== undefined) requireShown(app, name, sentTo);
    const existing = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) => q.eq("appId", appId).eq("space", space).eq("name", name))
      .unique();
    if (existing?.source === "platform") throw new ConvexError(`${name} is set by ${PRODUCT_NAME}`);
    if (!existing) {
      const count = (
        await ctx.db
          .query("microAppSecrets")
          .withIndex("by_app_space_name", (q) => q.eq("appId", appId).eq("space", space))
          .take(MAX_ROWS)
      ).length;
      if (count >= MAX_ROWS) throw new ConvexError("This app has too many secrets");
    }
    await putSecret(ctx, {
      appId,
      space,
      name,
      cipher: await sealForApp(ctx, appId, value),
      source: "owner",
      sentTo: hostOf(app.neededSecrets, name),
      updatedBy: user._id,
    });
    await reachSpace(ctx, app, space);
    return null;
  },
});

/** The owner's yes to where the app now sends a key that is held: `host` is the one they were shown, null for none. */
export const allowSecret = mutation({
  args: { appId: v.id("microApps"), name: v.string(), host: v.union(v.string(), v.null()) },
  handler: async (ctx, { appId, name, host }) => {
    const { app } = await requireAppManager(ctx, appId);
    requireShown(app, name, host);
    for (const which of ["preview", "live"] as const) {
      const row = await ctx.db
        .query("microAppSecrets")
        .withIndex("by_app_space_name", (q) => q.eq("appId", appId).eq("space", which).eq("name", name))
        .unique();
      if (!row || !isHeld(row, app.neededSecrets)) continue;
      await ctx.db.patch(row._id, { sentTo: host });
      await reachSpace(ctx, app, which);
    }
    return null;
  },
});

/** A space's keys changed: a published app gets them only by redeploying its machine, a running preview at once. */
async function reachSpace(ctx: MutationCtx, app: Doc<"microApps">, which: Space): Promise<void> {
  if (which === "preview") return await refreshPreviewSoon(ctx, app);
  if (app.liveReleaseId && app.status === "live") await ctx.scheduler.runAfter(0, internal.microApps.releases.redeploy, { appId: app._id });
}

export const deleteSecret = mutation({
  args: { appId: v.id("microApps"), space, name: v.string() },
  handler: async (ctx, { appId, space, name }) => {
    const { app } = await requireAppManager(ctx, appId);
    const existing = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) => q.eq("appId", appId).eq("space", space).eq("name", name))
      .unique();
    if (!existing) return null;
    if (existing.source === "platform") throw new ConvexError(`${name} is set by ${PRODUCT_NAME}`);
    await ctx.db.delete(existing._id);
    await reachSpace(ctx, app, space);
    return null;
  },
});

// ---------------------------------------------------------------------------
// The preview follows its space at once

/** After a preview value changes: a running preview rewrites its .env.local, which next dev reloads. */
export async function refreshPreviewSoon(ctx: MutationCtx, app: Doc<"microApps">): Promise<void> {
  if (app.sessionId) await ctx.scheduler.runAfter(0, internal.microApps.secrets.refreshPreview, { sessionId: app.sessionId });
}

export const refreshPreview = internalAction({
  args: { sessionId: v.id("microAppSessions") },
  handler: async (_ctx, { sessionId }): Promise<null> => {
    const target = flueTarget();
    if (!target) return null;
    // A preview that is not running gets the values when it next starts, so
    // a failure here only delays them; it is logged, not retried.
    try {
      const res = await fetch(`${target.url}/jobs/micro-app-preview-env`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) },
        body: JSON.stringify({ sessionId }),
      });
      // eslint-disable-next-line no-console -- an action's only record of a failed refresh
      if (!res.ok) console.warn(`[microApps] preview values not refreshed for ${sessionId}: HTTP ${res.status}`);
    } catch (error) {
      // eslint-disable-next-line no-console -- an action's only record of a failed refresh
      console.warn(`[microApps] preview values not refreshed for ${sessionId}:`, error instanceof Error ? error.message : error);
    }
    return null;
  },
});

// ---------------------------------------------------------------------------
// The preview never holds an owner's key
//
// The builder's sandbox runs the preview and the builder's own shell, so
// anything the preview can read the builder could read, and send to its
// model. An owner's preview value therefore never enters the sandbox: the
// app's code gets a placeholder, and the provider's network edge, outside
// the sandbox, puts the value into the one header of requests to the one host
// the app declared for it (casuro.json; the owner sees the host in
// Secrets). Where the provider has no such edge, the app gets a pass and
// Casuro adds the key instead (keyRelay.ts). A key with no declared host is not used by the preview at all.
// The published app is unchanged: its machine gets the live values.

export const neededSecret = v.object({
  name: v.string(),
  description: v.string(),
  host: v.optional(v.string()),
  header: v.optional(v.string()),
  format: v.optional(v.string()),
});
export type NeededSecret = { name: string; description: string; host?: string; header?: string; format?: string };

// A hostname, lowercase, at least one dot: no wildcard, port, path or IP.
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HEADER = /^[A-Za-z0-9-]{1,64}$/;
// Headers the edge must not set: they would change where or as whom the request goes.
const RESERVED_HEADERS = new Set(["host", "cookie", "content-length", "transfer-encoding", "connection", "proxy-authorization"]);
// Where a format puts the key: as it is, or for a Basic header, the key and
// a colon in base64 (the key as user, no password: Ashby, Stripe).
export const KEY_SLOT = "{key}";
export const BASIC_KEY_SLOT = "{key:basic}";
const KEY_SLOTS = [KEY_SLOT, BASIC_KEY_SLOT] as const;
export type KeySlot = (typeof KEY_SLOTS)[number];

/** The one slot a format holds, or null when it holds none or more than one. */
export function formatSlot(format: string): KeySlot | null {
  const held = KEY_SLOTS.filter((slot) => format.includes(slot));
  return held.length === 1 && format.split(held[0]).length === 2 ? held[0] : null;
}

/** The key as `slot` takes it. */
export function slotValue(slot: KeySlot, value: string): string {
  return slot === BASIC_KEY_SLOT ? toBase64(new TextEncoder().encode(`${value}:`)) : value;
}

/** A usable format with its slot filled with the key. */
export function fillFormat(format: string, value: string): string {
  const slot = formatSlot(format);
  if (!slot) throw new Error("the format must hold {key} or {key:basic} once");
  return format.replace(slot, () => slotValue(slot, value));
}

/** Why a declared host, header and format cannot carry a key in the preview, or null. */
export function injectionProblem(s: { host?: string; header?: string; format?: string }): string | null {
  if (!s.host) return "no host";
  if (!HOST.test(s.host)) return "not a hostname";
  const header = s.header ?? "Authorization";
  if (!HEADER.test(header) || RESERVED_HEADERS.has(header.toLowerCase())) return "not a header the key can go in";
  const format = s.format ?? KEY_SLOT;
  if (format.length > 200 || /[\r\n]/.test(format) || !formatSlot(format)) return "the format must hold {key} or {key:basic} once";
  return null;
}

/** A needed secret as stored: trimmed, and its routing kept only when it can be used. */
export function cleanNeededSecret(s: NeededSecret): NeededSecret {
  const base = { name: s.name, description: s.description.slice(0, 300) };
  const routed = { host: s.host?.trim().toLowerCase(), header: s.header?.trim() || "Authorization", format: s.format ?? KEY_SLOT };
  return injectionProblem(routed) ? base : { ...base, host: routed.host, header: routed.header, format: routed.format };
}

/** The value the app's code sees in the preview for a key the edge fills in. */
export function previewPlaceholder(name: string): string {
  return `casuro-preview-placeholder-${name}`;
}

/**
 * The preview's variables: the platform's as they are; each owner key the
 * edge sends for the app (a declared host) as a placeholder; and each key
 * the app holds itself (no host: a webhook's signing secret, a certificate
 * it signs passes with) as its preview value, which the builder can read.
 * Preview values are test
 * values kept apart from live ones, and without them a webhook or a signed
 * pass could only be tried once published.
 */
export function previewSandboxEnv(
  space: Record<string, string>,
  needed: NeededSecret[],
  owner: Set<string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  const routed = new Set(needed.filter((s) => s.host && !injectionProblem(s)).map((s) => s.name));
  for (const [name, value] of Object.entries(space)) {
    if (!owner.has(name)) env[name] = value;
    else if (!routed.has(name)) env[name] = value;
  }
  for (const name of routed) if (owner.has(name)) env[name] = previewPlaceholder(name);
  return env;
}

export type PreviewNetworkRule = { host: string; headers: Record<string, string> };

/** The edge's rules: one per host, each header with its key filled in. */
export function previewNetworkRules(
  space: Record<string, string>,
  needed: NeededSecret[],
  owner: Set<string>,
): PreviewNetworkRule[] {
  const byHost = new Map<string, Record<string, string>>();
  for (const s of needed) {
    const value = space[s.name];
    if (!owner.has(s.name) || value === undefined || !s.host || injectionProblem(s)) continue;
    // A value that would break the header line is not sent.
    if (/[\r\n]/.test(value)) continue;
    const headers = byHost.get(s.host) ?? {};
    headers[s.header ?? "Authorization"] = fillFormat(s.format ?? KEY_SLOT, value);
    byHost.set(s.host, headers);
  }
  return [...byHost].map(([host, headers]) => ({ host, headers }));
}
