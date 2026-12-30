import { ConvexError, v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { requireActiveMember } from "../lib/auth";
import { requireServerSecret } from "../lib/serverSecret";
import { appManagerOrGone, isAppManager, requireAppManager } from "./access";
import { createAppRecords, requireAppCreator } from "./apps";
import { pickedMate } from "./builderMate";
import { signedInAs } from "./actAs";
import { microAppsEnabled, requireMicroApps } from "./flag";
import { declaredJob } from "./jobs";
import { providersFromEnv } from "./providers";
import { slugFromName, validSlug } from "./slugs";
import { PRODUCT_NAME } from "../lib/product";

// Playbooks: finished apps on a shelf. Picking one makes a new app that
// starts as a copy of it - its code, its data model in plain words, its
// declared secrets and its cover - so the app opens already working and
// its owner says what to change, instead of describing it from nothing.
//
// A playbook is made from an app that exists (saveFromApp, run by Casuro:
// `npx convex run microApps/playbooks:saveFromApp ...`): the app's
// repository bundle is copied under the playbook's own key, so the
// playbook never changes when its source does. Starting from one copies
// that bundle to the new app's key and sets the app's head commit; the
// builder's sandbox then restores it as it restores any saved app. The
// new app has its own empty preview database, so the builder's host
// applies the playbook's migrations and runs its scripts/seed.mjs once
// (apps/agents/flue micro-app-builder.ts) and reports back (seeded).
//
// Who sees one: a playbook belongs to the account that made it and is
// either that account's alone or public, for every account. Casuro's own
// are marked official, which only the command line can do. Every app started from a playbook is
// counted and kept (microAppPlaybookUses): what its maker will be paid from.
//
// Nothing of the source app's data travels: only what is in its
// repository. Its secrets' values never do; their names and what they are
// for do, so the new owner is asked for their own.

const PLAYBOOK_PREFIX = "_platform/playbooks/";
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

const playbookKey = (slug: string) => `${PLAYBOOK_PREFIX}${slug}.bundle`;

/** The first message of an app started from a playbook with a README. */
export const PLAYBOOK_FIRST_MESSAGE =
  "I started this app from a playbook. Read README.md, then tell me in a few lines what it does and what I need to set up before it works: which keys to add in Secrets, which accounts or outside settings it needs, and anything to fill in on first open. Say which of those are already done. Do not change anything yet.";

/** The bytes at one key, copied to another. Only in an action. */
async function copyBundle(fromKey: string, toKey: string): Promise<number> {
  const files = providersFromEnv().files;
  const got = await fetch(await files.presignGet({ key: fromKey }));
  if (!got.ok) throw new ConvexError(`The code could not be read (${got.status})`);
  const bytes = await got.arrayBuffer();
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_BUNDLE_BYTES) throw new ConvexError("The code is empty or too large to copy");
  const put = await fetch(await files.presignPut({ key: toKey, contentType: "application/octet-stream" }), {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream" },
    body: bytes,
  });
  if (!put.ok) throw new ConvexError(`The code could not be written (${put.status})`);
  return bytes.byteLength;
}

type Visibility = "organization" | "public";

/** A playbook from before ownership is Casuro's: official and public. */
const isOfficial = (p: Doc<"microAppPlaybooks">) => p.official ?? !p.organizationId;
const visibilityOf = (p: Doc<"microAppPlaybooks">): Visibility => p.visibility ?? "public";

/** Whether an account finds a playbook in its library and may start from it. */
export function canUsePlaybook(playbook: Doc<"microAppPlaybooks">, organizationId: Id<"organizations">): boolean {
  if (!playbook.published) return false;
  return visibilityOf(playbook) === "public" || playbook.organizationId === organizationId;
}

/** What the library shows of a playbook. */
async function shelfCard(ctx: Pick<QueryCtx, "db">, playbook: Doc<"microAppPlaybooks">, organizationId: Id<"organizations">) {
  const owner = playbook.organizationId ? await ctx.db.get(playbook.organizationId) : null;
  return {
    _id: playbook._id,
    slug: playbook.slug,
    kind: playbook.kind,
    title: playbook.title,
    about: playbook.about,
    coverUrl: playbook.cover?.url ?? null,
    official: isOfficial(playbook),
    visibility: visibilityOf(playbook),
    /** Who made it, as the library names them. */
    by: isOfficial(playbook) ? PRODUCT_NAME : (owner?.name ?? "A user"),
    /** Made by the account looking: it can change or remove it. */
    mine: Boolean(playbook.organizationId && playbook.organizationId === organizationId),
    uses: playbook.uses ?? 0,
  };
}

/**
 * The library as one account sees it: every public playbook and its own,
 * official first, then by its place on the shelf, then the most used.
 * Empty for an account without Apps.
 */
export const list = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    if (!microAppsEnabled(organizationId)) return [];
    try {
      await requireActiveMember(ctx, organizationId);
    } catch {
      return [];
    }
    const playbooks = (await ctx.db.query("microAppPlaybooks").take(500)).filter((p) => canUsePlaybook(p, organizationId));
    playbooks.sort(
      (a, b) =>
        Number(isOfficial(b)) - Number(isOfficial(a)) ||
        a.order - b.order ||
        (b.uses ?? 0) - (a.uses ?? 0) ||
        a.title.localeCompare(b.title),
    );
    return await Promise.all(playbooks.map((p) => shelfCard(ctx, p, organizationId)));
  },
});

/** The playbook made from one app, for its Playbook panel; null when it has none. */
export const forApp = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const managed = await appManagerOrGone(ctx, appId);
    if (!managed) return null;
    const { app } = managed;
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    const playbook = await playbookOfApp(ctx, app);
    return {
      /** Started from a playbook itself: it cannot become one. */
      fromPlaybook: Boolean(session?.playbook),
      /** Nothing saved yet: there is no version to make a playbook from. */
      canSave: Boolean(session?.headCommit) && !session?.playbook,
      headCommit: session?.headCommit ?? null,
      playbook: playbook
        ? {
            _id: playbook._id,
            title: playbook.title,
            about: playbook.about,
            visibility: visibilityOf(playbook),
            published: playbook.published,
            official: isOfficial(playbook),
            headCommit: playbook.headCommit,
            uses: playbook.uses ?? 0,
            coverUrl: playbook.cover?.url ?? null,
            coverCustom: Boolean(playbook.coverCustom),
          }
        : null,
      /** The app's README.md as of its last saved version: how to use a playbook made from it. */
      readme: app.readme ?? null,
    };
  },
});

/** The playbook an app's own account made from it. */
export async function playbookOfApp(ctx: Pick<QueryCtx, "db">, app: Doc<"microApps">): Promise<Doc<"microAppPlaybooks"> | null> {
  const made = await ctx.db
    .query("microAppPlaybooks")
    .withIndex("by_source", (q) => q.eq("sourceAppId", app._id))
    .take(10);
  return made.find((p) => p.organizationId === app.organizationId) ?? null;
}

/** An account is deleted: the playbooks only it could use go, with their pictures and code. Public ones stay for everybody else. */
export async function dropPlaybooksOf(ctx: MutationCtx, apps: Doc<"microApps">[]): Promise<void> {
  const keys: string[] = [];
  for (const app of apps) {
    const playbook = await playbookOfApp(ctx, app);
    if (!playbook || visibilityOf(playbook) === "public") continue;
    if (playbook.cover) await ctx.storage.delete(playbook.cover.storageId).catch(() => undefined);
    await ctx.db.delete(playbook._id);
    keys.push(playbook.repoKey);
  }
  if (keys.length > 0) await ctx.scheduler.runAfter(0, internal.microApps.playbooks.dropCode, { keys, attempt: 0 });
}

const DROP_TRIES = 6;

/** Deletes playbooks' code from the file store, tried again an hour later while some is left. */
export const dropCode = internalAction({
  args: { keys: v.array(v.string()), attempt: v.number() },
  handler: async (ctx, { keys, attempt }): Promise<null> => {
    const left: string[] = [];
    for (const key of keys) {
      try {
        await providersFromEnv().files.deletePlatformObject({ key });
      } catch (error) {
        left.push(key);
        // eslint-disable-next-line no-console -- for the server log: code of a deleted account is still stored
        console.error(`${attempt + 1 < DROP_TRIES ? "" : "ALERT "}[apps] a deleted account's playbook is still stored: ${key}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (left.length > 0 && attempt + 1 < DROP_TRIES) await ctx.scheduler.runAfter(3_600_000, internal.microApps.playbooks.dropCode, { keys: left, attempt: attempt + 1 });
    return null;
  },
});

// ---------------------------------------------------------------------------
// Putting an app on the shelf (Casuro's own, from the command line)

export const sourceForPlaybook = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted") throw new ConvexError("No such app");
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    if (!session?.headCommit) throw new ConvexError("This app has no saved version to make a playbook from");
    return {
      repoKey: app.repo.key,
      headCommit: session.headCommit,
      dataModel: session.dataModel ?? null,
      neededSecrets: app.neededSecrets ?? null,
      jobs: app.jobs ?? null,
      webhooks: app.webhooks ?? null,
      coverStorageId: app.cover?.storageId ?? null,
      readme: app.readme ?? null,
    };
  },
});

export const putOnShelf = internalMutation({
  args: {
    slug: v.string(),
    title: v.string(),
    about: v.string(),
    order: v.number(),
    repoKey: v.string(),
    headCommit: v.string(),
    dataModel: v.optional(v.string()),
    neededSecrets: v.optional(
      v.array(
        v.object({
          name: v.string(),
          description: v.string(),
          host: v.optional(v.string()),
          header: v.optional(v.string()),
          format: v.optional(v.string()),
        })
      )
    ),
    jobs: v.optional(v.array(declaredJob)),
    webhooks: v.optional(v.array(v.string())),
    coverStorageId: v.optional(v.id("_storage")),
    // The picture was uploaded by its maker, not copied from the app.
    coverCustom: v.optional(v.boolean()),
    readme: v.optional(v.string()),
    sourceAppId: v.id("microApps"),
    // Whose it is and who finds it; absent for Casuro's own from the
    // command line, which are official and public.
    organizationId: v.optional(v.id("organizations")),
    createdBy: v.optional(v.id("users")),
    visibility: v.optional(v.union(v.literal("organization"), v.literal("public"))),
    official: v.optional(v.boolean()),
  },
  handler: async (ctx, { coverStorageId, coverCustom, readme, ...fields }): Promise<Id<"microAppPlaybooks">> => {
    const now = Date.now();
    const coverUrl = coverStorageId ? await ctx.storage.getUrl(coverStorageId) : null;
    const cover = coverStorageId && coverUrl ? { storageId: coverStorageId, url: coverUrl } : undefined;
    const existing = await ctx.db
      .query("microAppPlaybooks")
      .withIndex("by_slug", (q) => q.eq("slug", fields.slug))
      .unique();
    if (existing) {
      const previous = existing.cover?.storageId;
      // Saved again: back on the shelf, at the app's latest version.
      await ctx.db.patch(existing._id, { ...fields, cover, coverCustom, readme, published: true, updatedAt: now });
      if (previous && previous !== coverStorageId) await ctx.storage.delete(previous).catch(() => undefined);
      return existing._id;
    }
    return await ctx.db.insert("microAppPlaybooks", {
      ...fields,
      kind: "app",
      cover,
      ...(coverCustom ? { coverCustom } : {}),
      ...(readme ? { readme } : {}),
      published: true,
      createdAt: now,
      updatedAt: now,
    });
  },
});

/**
 * Put an app on the shelf, or bring its playbook up to the app's latest
 * saved version: `npx convex run microApps/playbooks:saveFromApp
 * '{"appId":"...","slug":"team-expenses","title":"Team expenses","about":"..."}'`.
 */
export const saveFromApp = internalAction({
  args: {
    appId: v.id("microApps"),
    slug: v.string(),
    title: v.string(),
    about: v.string(),
    order: v.optional(v.number()),
  },
  handler: async (ctx, { appId, slug, title, about, order }): Promise<{ playbookId: Id<"microAppPlaybooks">; bytes: number }> => {
    if (!validSlug(slug)) throw new ConvexError("A playbook's slug is lowercase letters, digits and dashes");
    if (!title.trim() || !about.trim()) throw new ConvexError("A playbook needs a title and a line about it");
    const source = await ctx.runQuery(internal.microApps.playbooks.sourceForPlaybook, { appId });
    const repoKey = playbookKey(slug);
    const bytes = await copyBundle(source.repoKey, repoKey);
    // Its own copy of the cover: the app's is deleted when it is retaken.
    let coverStorageId: Id<"_storage"> | undefined;
    if (source.coverStorageId) {
      const picture = await ctx.storage.get(source.coverStorageId);
      if (picture) coverStorageId = await ctx.storage.store(picture);
    }
    const playbookId: Id<"microAppPlaybooks"> = await ctx.runMutation(internal.microApps.playbooks.putOnShelf, {
      slug,
      title: title.trim().slice(0, 80),
      about: about.trim().slice(0, 200),
      order: order ?? 100,
      repoKey,
      headCommit: source.headCommit,
      ...(source.dataModel ? { dataModel: source.dataModel } : {}),
      ...(source.neededSecrets ? { neededSecrets: source.neededSecrets } : {}),
      ...(source.jobs ? { jobs: source.jobs } : {}),
      ...(source.webhooks ? { webhooks: source.webhooks } : {}),
      ...(coverStorageId ? { coverStorageId } : {}),
      ...(source.readme ? { readme: source.readme } : {}),
      sourceAppId: appId,
      // From the command line: Casuro's own.
      official: true,
      visibility: "public",
    });
    return { playbookId, bytes };
  },
});

/** Mark a playbook as Casuro's own, or take the mark off. Command line only. */
export const setOfficial = internalMutation({
  args: { slug: v.string(), official: v.boolean() },
  handler: async (ctx, { slug, official }) => {
    const playbook = await ctx.db
      .query("microAppPlaybooks")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!playbook) throw new ConvexError("No such playbook");
    await ctx.db.patch(playbook._id, { official, updatedAt: Date.now() });
    return null;
  },
});

// ---------------------------------------------------------------------------
// An account's own playbooks, made from the app's Playbook panel

const MAX_TITLE = 80;
const MAX_ABOUT = 200;

/**
 * Who is saving, what from, and under which name: checked in one place
 * before any code is copied. An app has one playbook of its account's;
 * saving again brings that one up to date.
 */
export const prepareSave = internalMutation({
  args: {
    appId: v.id("microApps"),
    title: v.string(),
    about: v.string(),
    visibility: v.union(v.literal("organization"), v.literal("public")),
    cover: v.optional(v.id("_storage")),
    appCover: v.optional(v.boolean()),
    // The builder saving it for the person its conversation belongs to
    // (manage.ts), who was checked there; a page's save names nobody.
    asUser: v.optional(v.id("users")),
  },
  handler: async (ctx, { appId, title, about, cover, appCover, asUser }) => {
    const { app, user } = asUser ? await managedApp(ctx, appId, asUser) : await requireAppManager(ctx, appId);
    if (!title.trim() || !about.trim()) throw new ConvexError("A playbook needs a title and a line about it");
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    // A copy of someone's playbook is not put back on the shelf as one's own.
    if (session?.playbook) throw new ConvexError("An app started from a playbook cannot be saved as one");
    if (!session?.headCommit) throw new ConvexError("This app has no saved version to make a playbook from");
    // People who start from it are told how to use it, by its README.
    if (!app.readme) throw new ConvexError("Write the app's README first");
    if (cover) await requireCoverPicture(ctx, cover);
    const existing = await playbookOfApp(ctx, app);
    // Its own name in the file store: the title, and the app it came from,
    // so two accounts' "Team expenses" never share one.
    const slug = existing?.slug ?? `${slugFromName(title).slice(0, 40)}-${String(appId).slice(-8).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
    return {
      slug,
      organizationId: app.organizationId,
      userId: user._id,
      // Casuro's mark stays on a playbook that has it; a page never gives it.
      official: existing?.official ?? false,
      order: existing?.order ?? 100,
      repoKey: app.repo.key,
      headCommit: session.headCommit,
      dataModel: session.dataModel ?? null,
      neededSecrets: app.neededSecrets ?? null,
      jobs: app.jobs ?? null,
      webhooks: app.webhooks ?? null,
      coverStorageId: app.cover?.storageId ?? null,
      readme: app.readme ?? null,
      // An uploaded picture is kept on a later save, unless one is
      // uploaded again or the app's own is asked for.
      keptCover: !cover && !appCover && existing?.coverCustom && existing.cover ? existing.cover.storageId : null,
    };
  },
});

/** A picture of at most 5 MB, as a playbook's cover. */
const MAX_COVER_BYTES = 5 * 1024 * 1024;

async function requireCoverPicture(ctx: Pick<QueryCtx, "db">, storageId: Id<"_storage">): Promise<void> {
  const file = await ctx.db.system.get(storageId);
  if (!file) throw new ConvexError("The picture was not uploaded");
  if (!file.contentType?.startsWith("image/")) throw new ConvexError("A playbook's picture must be an image");
  if (file.size > MAX_COVER_BYTES) throw new ConvexError("That picture is too large (5 MB at most)");
}

/** Where the Playbook panel uploads a picture of the maker's own, for its next save. */
export const coverUploadUrl = mutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    await requireAppManager(ctx, appId);
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Save an app as a playbook, or bring its playbook up to the app's latest
 * saved version: for its account alone, or for everyone.
 */
export const save = action({
  args: {
    appId: v.id("microApps"),
    title: v.string(),
    about: v.string(),
    visibility: v.union(v.literal("organization"), v.literal("public")),
    // A picture its maker uploaded (coverUploadUrl), in place of the app's.
    cover: v.optional(v.id("_storage")),
    // Back to the app's own picture, in place of an uploaded one.
    appCover: v.optional(v.boolean()),
  },
  handler: (ctx, args): Promise<{ playbookId: Id<"microAppPlaybooks"> }> => saveAsPlaybook(ctx, args),
});

/** The save itself, for a page (save) and for the builder (manage.ts, with `asUser`). */
export async function saveAsPlaybook(
  ctx: ActionCtx,
  args: {
    appId: Id<"microApps">;
    title: string;
    about: string;
    visibility: "organization" | "public";
    cover?: Id<"_storage">;
    appCover?: boolean;
    asUser?: Id<"users">;
  },
): Promise<{ playbookId: Id<"microAppPlaybooks"> }> {
    const ready: {
      slug: string;
      organizationId: Id<"organizations">;
      userId: Id<"users">;
      official: boolean;
      order: number;
      repoKey: string;
      headCommit: string;
      dataModel: string | null;
      neededSecrets: Doc<"microAppPlaybooks">["neededSecrets"] | null;
      jobs: Doc<"microAppPlaybooks">["jobs"] | null;
      webhooks: string[] | null;
      coverStorageId: Id<"_storage"> | null;
      readme: string | null;
      keptCover: Id<"_storage"> | null;
    } = await ctx.runMutation(internal.microApps.playbooks.prepareSave, args);
    const repoKey = playbookKey(ready.slug);
    await copyBundle(ready.repoKey, repoKey);
    // The maker's picture as uploaded or as kept; otherwise a copy of the app's.
    const custom = args.cover ?? ready.keptCover ?? undefined;
    let coverStorageId: Id<"_storage"> | undefined = custom;
    if (!custom && ready.coverStorageId) {
      const picture = await ctx.storage.get(ready.coverStorageId);
      if (picture) coverStorageId = await ctx.storage.store(picture);
    }
    const playbookId: Id<"microAppPlaybooks"> = await ctx.runMutation(internal.microApps.playbooks.putOnShelf, {
      slug: ready.slug,
      title: args.title.trim().slice(0, MAX_TITLE),
      about: args.about.trim().slice(0, MAX_ABOUT),
      order: ready.order,
      repoKey,
      headCommit: ready.headCommit,
      ...(ready.dataModel ? { dataModel: ready.dataModel } : {}),
      ...(ready.neededSecrets ? { neededSecrets: ready.neededSecrets } : {}),
      ...(ready.jobs ? { jobs: ready.jobs } : {}),
      ...(ready.webhooks ? { webhooks: ready.webhooks } : {}),
      ...(coverStorageId ? { coverStorageId } : {}),
      ...(custom ? { coverCustom: true } : {}),
      ...(ready.readme ? { readme: ready.readme } : {}),
      sourceAppId: args.appId,
      organizationId: ready.organizationId,
      createdBy: ready.userId,
      visibility: args.visibility,
      official: ready.official,
    });
    return { playbookId };
}

/**
 * Take an app's playbook out of the library. Apps already started from it
 * keep everything; the playbook's row and its count stay, so what it was
 * used for is not lost, and saving again puts it back.
 */
export const unpublish = mutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const { app } = await requireAppManager(ctx, appId);
    await takeOffShelf(ctx, app);
    return null;
  },
});

/** Whether there was a playbook to take out of the library. */
export async function takeOffShelf(ctx: MutationCtx, app: Doc<"microApps">): Promise<boolean> {
  const playbook = await playbookOfApp(ctx, app);
  if (!playbook) return false;
  await ctx.db.patch(playbook._id, { published: false, updatedAt: Date.now() });
  return true;
}

/** The app and a person who may manage it, named by a caller that already knows who (prepareSave's `asUser`). */
async function managedApp(ctx: MutationCtx, appId: Id<"microApps">, userId: Id<"users">) {
  const app = await ctx.db.get(appId);
  const user = await ctx.db.get(userId);
  if (!app || app.status === "deleted" || !user) throw new ConvexError("App not found");
  requireMicroApps(app.organizationId);
  if (!(await isAppManager(ctx, app, user._id))) throw new ConvexError("Not authorized for this app");
  return { app, user };
}

export const setPublished = internalMutation({
  args: { slug: v.string(), published: v.boolean() },
  handler: async (ctx, { slug, published }) => {
    const playbook = await ctx.db
      .query("microAppPlaybooks")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!playbook) throw new ConvexError("No such playbook");
    await ctx.db.patch(playbook._id, { published, updatedAt: Date.now() });
    return null;
  },
});

// ---------------------------------------------------------------------------
// Starting an app from one

/** The new app's rows, made as any app's are, with what the copy needs. */
export const begin = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    playbookId: v.id("microAppPlaybooks"),
    mateId: v.optional(v.id("mates")),
    // Who it is for, from a caller that already knows (forMates.ts); else whoever is signed in.
    asUser: v.optional(v.id("users")),
  },
  handler: async (ctx, { organizationId, playbookId, mateId, asUser }) => {
    requireMicroApps(organizationId);
    const person = asUser ? await ctx.db.get(asUser) : null;
    if (asUser && !person) throw new ConvexError("Not authorized for this account");
    const user = await requireAppCreator(person ? signedInAs(ctx, person) : ctx, organizationId);
    if (mateId) await pickedMate(ctx, mateId, organizationId, user._id);
    const playbook = await ctx.db.get(playbookId);
    if (!playbook || !canUsePlaybook(playbook, organizationId)) throw new ConvexError("That playbook is not on the shelf");
    // With a README, the builder's chat opens by asking it to read it and
    // say what the new owner must bring (sent once, as any first prompt is).
    const { appId, sessionId } = await createAppRecords(ctx, {
      organizationId,
      userId: user._id,
      name: playbook.title,
      mateId,
      ...(playbook.readme ? { prompt: PLAYBOOK_FIRST_MESSAGE } : {}),
    });
    // Counted and kept: what a playbook's maker will be paid from.
    await ctx.db.patch(playbookId, { uses: (playbook.uses ?? 0) + 1 });
    await ctx.db.insert("microAppPlaybookUses", {
      playbookId,
      ...(playbook.organizationId ? { ownerOrganizationId: playbook.organizationId } : {}),
      appId,
      organizationId,
      userId: user._id,
      at: Date.now(),
    });
    const app = await ctx.db.get(appId);
    if (!app) throw new ConvexError("The app could not be created");
    return { appId, sessionId, appRepoKey: app.repo.key, playbookRepoKey: playbook.repoKey, coverStorageId: playbook.cover?.storageId ?? null };
  },
});

/** The copy landed: the app now stands at the playbook's version. */
export const finish = internalMutation({
  args: {
    appId: v.id("microApps"),
    sessionId: v.id("microAppSessions"),
    playbookId: v.id("microAppPlaybooks"),
    coverStorageId: v.optional(v.id("_storage")),
  },
  handler: async (ctx, { appId, sessionId, playbookId, coverStorageId }) => {
    const playbook = await ctx.db.get(playbookId);
    if (!playbook) throw new ConvexError("That playbook is gone");
    const now = Date.now();
    await ctx.db.patch(sessionId, {
      headCommit: playbook.headCommit,
      ...(playbook.dataModel ? { dataModel: playbook.dataModel } : {}),
      playbook: { playbookId, title: playbook.title, seeded: false },
      updatedAt: now,
    });
    const coverUrl = coverStorageId ? await ctx.storage.getUrl(coverStorageId) : null;
    await ctx.db.patch(appId, {
      updatedAt: now,
      ...(playbook.neededSecrets ? { neededSecrets: playbook.neededSecrets } : {}),
      ...(playbook.jobs ? { jobs: playbook.jobs } : {}),
      ...(playbook.webhooks ? { webhooks: playbook.webhooks } : {}),
      ...(playbook.readme ? { readme: playbook.readme } : {}),
      ...(coverStorageId && coverUrl ? { cover: { storageId: coverStorageId, url: coverUrl, at: now, commit: playbook.headCommit } } : {}),
    });
    await ctx.db.insert("microAppCommits", {
      appId,
      sessionId,
      sha: playbook.headCommit,
      message: `Started from the playbook "${playbook.title}"`,
      files: [],
      ...(playbook.jobs ? { jobs: playbook.jobs } : {}),
      ...(playbook.webhooks ? { webhooks: playbook.webhooks } : {}),
      at: now,
    });
    return null;
  },
});

/**
 * A new app that starts as a copy of a playbook. The caller is taken to it
 * when this returns: by then its code is in place, so the builder's sandbox
 * restores the playbook and not the bare starter.
 */
export const start = action({
  args: {
    organizationId: v.id("organizations"),
    playbookId: v.id("microAppPlaybooks"),
    mateId: v.optional(v.id("mates")),
  },
  handler: async (ctx, args): Promise<{ appId: Id<"microApps"> }> => {
    const { appId } = await startApp(ctx, args);
    return { appId };
  },
});

/** The start itself, for the Apps page (start) and for a mate (forMates.ts, with `asUser`). */
export async function startApp(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; playbookId: Id<"microAppPlaybooks">; mateId?: Id<"mates">; asUser?: Id<"users"> },
): Promise<{ appId: Id<"microApps">; sessionId: Id<"microAppSessions"> }> {
    const begun: {
      appId: Id<"microApps">;
      sessionId: Id<"microAppSessions">;
      appRepoKey: string;
      playbookRepoKey: string;
      coverStorageId: Id<"_storage"> | null;
    } = await ctx.runMutation(internal.microApps.playbooks.begin, args);
    await copyBundle(begun.playbookRepoKey, begun.appRepoKey);
    // The app's own copy of the picture, until its sandbox takes one.
    let coverStorageId: Id<"_storage"> | undefined;
    if (begun.coverStorageId) {
      const picture = await ctx.storage.get(begun.coverStorageId);
      if (picture) coverStorageId = await ctx.storage.store(picture);
    }
    await ctx.runMutation(internal.microApps.playbooks.finish, {
      appId: begun.appId,
      sessionId: begun.sessionId,
      playbookId: args.playbookId,
      ...(coverStorageId ? { coverStorageId } : {}),
    });
    return { appId: begun.appId, sessionId: begun.sessionId };
}

/** From the builder's host: the playbook's migrations and sample data are in this app's preview database. */
export const seeded = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }) => {
    requireServerSecret(secret);
    const session = await ctx.db.get(sessionId);
    if (!session?.playbook || session.playbook.seeded) return null;
    await ctx.db.patch(sessionId, { playbook: { ...session.playbook, seeded: true }, updatedAt: Date.now() });
    return null;
  },
});
