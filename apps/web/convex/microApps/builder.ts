import { ConvexError, v, type ObjectType } from "convex/values";
import { action, internalAction, internalQuery, mutation, query } from "../_generated/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { spendBlockedReason } from "../billing/credits";
import { lockLookup, sealForApp } from "../vault/keys";
import { imageModelsFor } from "../lib/ai/imageModel";
import { decryptSecret } from "../lib/keycrypto";
import { requireServerSecret } from "../lib/serverSecret";
import { appsDomain, spaceHost } from "./access";
import { cleanName, uniqueSlug } from "./apps";
import { isRouter } from "../lib/ai/catalog";
import { modelSpecsFor, routingSeedFor, siteFit } from "../lib/ai/routable";
import { builderMate, mateThinking } from "./builderMate";
import { BUILDER_SITE, builderAgentModels, builderRunsOn } from "./builderModel";
import { microAppsEnabled } from "./flag";
import { armSchedules, cleanJobs, jobsWin, sentJob } from "./jobs";
import { providersFromEnv } from "./providers";
import { RELEASE_LOG_PIECES, RELEASE_LOG_PIECE_CHARS, failRelease } from "./releases";
import {
  cleanNeededSecret,
  decryptedSpace,
  keepHosts,
  FLY_DEPLOY_TOKEN,
  neededSecret,
  ownerSecretNameProblem,
  ownerSecretNames,
  previewNetworkRules,
  previewSandboxEnv,
  putSecret,
  refreshPreviewSoon,
  type PreviewNetworkRule,
} from "./secrets";
import { relayPasses } from "./keyRelay";
import { cleanWebhooks, openWebhooks } from "./webhooks";
import { queuePush } from "./github";
import { slugFromName } from "./slugs";
import { dropClaim, takeClaim } from "./turnClaim";

// What Flue's MicroAppBuilder and release job call.
// Each takes the server secret first.
// The secret proves one of our servers is calling, not for whom, so every
// function works only on the session or release it is named, and refuses
// an app that is deleted or whose account no longer has Apps.

const MAX_MESSAGE = 4000;
const MAX_FILES = 1000;
const MAX_DATA_MODEL = 20_000;

async function sessionAndApp(ctx: Pick<QueryCtx, "db">, sessionId: Id<"microAppSessions">) {
  const session = await ctx.db.get(sessionId);
  if (!session) throw new ConvexError("Session not found");
  const app = await ctx.db.get(session.appId);
  if (!app || app.status === "deleted" || !microAppsEnabled(app.organizationId)) throw new ConvexError("App not found");
  return { session, app };
}

export const forAgent = query({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }) => {
    requireServerSecret(secret);
    const { session, app } = await sessionAndApp(ctx, sessionId);
    // Who the session is for, so the builder's commits carry a co-author.
    const creator = await ctx.db.get(session.createdBy);
    // The model picked in the builder's message box, else the one the
    // organization's registry gives the builder's site (builderModel.ts).
    const model = await builderRunsOn(ctx, app, session);
    // The mate the builder works as, when one was picked (builderMate.ts).
    const mate = await builderMate(ctx, session);
    const thinking = session.thinkingLevel ?? mateThinking(mate);
    // On Casuro Auto the builder's host picks a model for each message
    // from what the organization allows and the builder's site accepts
    // (lib/ai/routable.ts); a pinned model is described, so the host can
    // call one that is only in the organization's registry.
    const routing = isRouter(model) ? await routingSeedFor(ctx, app.organizationId, siteFit(BUILDER_SITE)) : null;
    return {
      model,
      models: routing ? routing.models : await modelSpecsFor(ctx, [model]),
      ...(routing ? { routing: { candidates: routing.candidates } } : {}),
      ...(thinking ? { thinkingLevel: thinking } : {}),
      ...(mate ? { mate: { name: mate.name, instructions: mate.instructions } } : {}),
      // Started from a playbook: whether its sample data is in yet (playbooks.ts).
      ...(session.playbook ? { playbook: { title: session.playbook.title, seeded: session.playbook.seeded } } : {}),
      // The picture models the organization allows, the usual one first
      // (the builder's generate_image, as a mate's).
      imageModels: await imageModelsFor(ctx, app.organizationId),
      // The version the app's cover shows (setCover), so the host retakes
      // one that is behind the latest saved version.
      coverCommit: app.cover?.commit ?? null,
      coverRecipe: app.cover?.recipe ?? null,
      // The page the owner wants on the cover, and the one it shows now.
      coverPath: app.coverPath ?? null,
      coverShows: app.cover?.path ?? null,
      // The models the builder may create sub-agents on (builderModel.ts).
      agentModels: await builderAgentModels(ctx, app),
      sandboxId: session.sandboxId ?? null,
      requester: creator
        ? { name: [creator.firstName, creator.lastName].filter(Boolean).join(" ") || null, email: creator.email }
        : null,
      appId: app._id,
      sessionId: session._id,
      organizationId: app.organizationId,
      name: app.name,
      slug: app.slug,
      stage: session.stage,
      dataModel: session.dataModel ?? null,
      dataModelApprovedAt: session.dataModelApprovedAt ?? null,
      headCommit: session.headCommit ?? null,
      repoKey: app.repo.key,
    };
  },
});

/** For the actions below: the session and its app, checked as the queries are. */
/**
 * Why the person who pays for this app's builder may not spend more, or
 * null: asked for each page builder it puts to work, as it starts and while
 * it works (apps/agents/flue src/app-helpers.ts).
 */
export const spendBlocked = query({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }): Promise<string | null> => {
    requireServerSecret(secret);
    const { session, app } = await sessionAndApp(ctx, sessionId);
    return await spendBlockedReason(ctx, app.organizationId, session.createdBy);
  },
});

export const sessionState = internalQuery({
  args: { sessionId: v.id("microAppSessions") },
  handler: async (ctx, { sessionId }) => await sessionAndApp(ctx, sessionId),
});

export const previewEnv = action({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }): Promise<Record<string, string>> => {
    requireServerSecret(secret);
    const { app }: { app: Doc<"microApps"> } = await ctx.runQuery(internal.microApps.builder.sessionState, { sessionId });
    if (!app.infra) throw new ConvexError("This app is still being set up");
    // Preview only: no live value ever reaches a sandbox, and no owner
    // value either: each is a placeholder the sandbox's network rules swap
    // for the value (previewNetwork).
    return previewSandboxEnv(await decryptedSpace(ctx, app, "preview"), app.neededSecrets ?? [], await ownerSecretNames(ctx, app, "preview"));
  },
});

/**
 * The rules for the preview sandbox's outgoing requests: for each owner
 * secret with a preview value that the app sends to one host in one header,
 * that header on requests to that host, with the value in it. Applied by
 * the provider's network edge, outside the sandbox, so neither the builder nor the
 * app's code can read it.
 */
export const previewNetwork = action({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }): Promise<PreviewNetworkRule[]> => {
    requireServerSecret(secret);
    const { app }: { app: Doc<"microApps"> } = await ctx.runQuery(internal.microApps.builder.sessionState, { sessionId });
    if (!app.infra) throw new ConvexError("This app is still being set up");
    return previewNetworkRules(await decryptedSpace(ctx, app, "preview"), app.neededSecrets ?? [], await ownerSecretNames(ctx, app, "preview"));
  },
});

/**
 * For a sandbox whose provider has no such edge: instead of each of those
 * keys a pass the app's keyFetch sends its request to Casuro with, which
 * adds the key there (keyRelay.ts).
 */
export const previewKeyPasses = action({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }): Promise<Record<string, string>> => {
    requireServerSecret(secret);
    const { app }: { app: Doc<"microApps"> } = await ctx.runQuery(internal.microApps.builder.sessionState, { sessionId });
    const owner = await ownerSecretNames(ctx, app, "preview");
    return await relayPasses(app._id, app.neededSecrets ?? [], owner, process.env.MICRO_APPS_GATEWAY_SECRET, Date.now());
  },
});

/** Where an app's one bundle was kept before each saved version had its own, and where a host from before that still writes. */
export const oldRepoKey = (appId: Id<"microApps">) => `_platform/repos/${appId}.bundle`;
/** Every bundle saved for an app since, and what is on its way in. */
export const repoPrefix = (appId: Id<"microApps">) => `_platform/repos/${appId}/`;
/** A place no version was saved in yet: a saved bundle is never written over. */
export const newRepoKey = (appId: Id<"microApps">) => `${repoPrefix(appId)}${crypto.randomUUID()}.bundle`;

/**
 * Where the saved history is read from, and where the next version goes.
 * `own` is asked by a host that sends the version's bundle and parent to
 * recordTurn; without it (an older host) the answer is the one address
 * every save shared.
 */
export const repoUrls = action({
  args: { secret: v.string(), sessionId: v.id("microAppSessions"), own: v.optional(v.boolean()) },
  handler: async (
    ctx,
    { secret, sessionId, own },
  ): Promise<{ getUrl: string | null; putUrl: string; head?: string | null; bundle?: string }> => {
    requireServerSecret(secret);
    const { app, session }: { app: Doc<"microApps">; session: Doc<"microAppSessions"> } = await ctx.runQuery(
      internal.microApps.builder.sessionState,
      { sessionId }
    );
    const files = providersFromEnv().files;
    const bundle = own ? newRepoKey(app._id) : oldRepoKey(app._id);
    const putUrl = await files.presignPut({ key: bundle, contentType: "application/octet-stream" });
    // Nothing has been saved before the first commit.
    const getUrl = session.headCommit ? await files.presignGet({ key: app.repo.key }) : null;
    return { getUrl, putUrl, ...(own ? { head: session.headCommit ?? null, bundle } : {}) };
  },
});

/** What casuro.json and README.md say at a saved version, as Flue reads them. */
export const versionFields = {
  // casuro.json's secrets at this commit; absent from an older Flue.
  neededSecrets: v.optional(v.array(neededSecret)),
  // casuro.json's job routes at this commit (microApps/jobs.ts); absent from an older Flue.
  jobs: v.optional(v.array(sentJob)),
  // casuro.json's webhook routes at this commit; absent from an older Flue.
  webhooks: v.optional(v.array(v.string())),
  // README.md at this commit, null when there is none; absent from an older Flue.
  readme: v.optional(v.union(v.string(), v.null())),
};
type VersionFields = ObjectType<typeof versionFields>;

export type Saved = { ok: true; head: string } | { refused: "moved"; head: string | null };

/**
 * The one way an app's saved version moves on, from a cloud turn, a Mac or
 * a restore: from `parent`, the version the new one was made on and holds,
 * and refused when that is no longer the newest. It runs in one
 * transaction, so of two saves made on one version only one goes through,
 * and the other's maker takes that one in and saves again. `bundle` is
 * where the version's whole history was uploaded before this.
 */
export async function saveVersion(
  ctx: MutationCtx,
  app: Doc<"microApps">,
  session: Doc<"microAppSessions">,
  { sha, message, files, parent, bundle, by, neededSecrets, jobs, webhooks, readme }: VersionFields & {
    sha: string;
    message: string;
    files: string[];
    /** Absent only from a host from before parents. */
    parent?: string | null;
    bundle: string;
    by?: string;
  },
): Promise<Saved> {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new ConvexError("A commit is named by its full sha");
  const head = session.headCommit ?? null;
  if (parent !== undefined) {
    // Asked again after its answer was lost.
    if (head === sha) return { ok: true, head };
    if (head !== parent) return { refused: "moved", head };
  } else if (head && head !== sha) {
    // A host that cannot say what its version was made on may not write
    // over one from a Mac, which its sandbox has never seen.
    const saved = await versionRow(ctx, app._id, head);
    if (saved?.by) return { refused: "moved", head };
  }
  const now = Date.now();
  const declaredJobs = jobs ? cleanJobs(jobs) : undefined;
  // A path declared as both is a job: only Casuro's clock may call it,
  // never a stranger (microApps/jobs.ts, jobsWin).
  const declaredWebhooks = webhooks ? jobsWin(cleanWebhooks(webhooks), declaredJobs ?? app.jobs ?? []) : null;
  // One entry a name, so a key has one host.
  const needed = neededSecrets
    ?.filter((s, i) => !ownerSecretNameProblem(s.name) && neededSecrets.findIndex((o) => o.name === s.name) === i)
    .slice(0, MAX_NEEDED_SECRETS)
    .map(cleanNeededSecret);
  if (needed) await keepHosts(ctx, app, needed);
  await ctx.db.insert("microAppCommits", {
    appId: app._id,
    sessionId: session._id,
    sha,
    message: message.slice(0, MAX_MESSAGE),
    files: files.slice(0, MAX_FILES),
    ...(declaredJobs ? { jobs: declaredJobs } : {}),
    ...(declaredWebhooks ? { webhooks: declaredWebhooks } : {}),
    bundle,
    ...(by ? { by } : {}),
    at: now,
  });
  await ctx.db.patch(session._id, { headCommit: sha, firstPageAt: undefined, updatedAt: now });
  await ctx.db.patch(app._id, {
    // Every reader of the app's code follows this to the newest version.
    repo: { ...app.repo, key: bundle },
    updatedAt: now,
    ...(needed ? { neededSecrets: needed } : {}),
    ...(declaredJobs ? { jobs: declaredJobs } : {}),
    ...(declaredWebhooks ? { webhooks: declaredWebhooks } : {}),
    ...(readme === undefined ? {} : { readme: cleanReadme(readme) }),
  });
  // Schedules follow the published version, so a saved one changes them
  // only once it is published; this keeps them true to that in any case.
  await armSchedules(ctx, app._id);
  // The commit, and the bundle written before this, go to its GitHub copy.
  await queuePush(ctx, app._id);
  return { ok: true, head: sha };
}

/** A saved version's row, or null when the app never saved it. */
export async function versionRow(ctx: Pick<QueryCtx, "db">, appId: Id<"microApps">, sha: string): Promise<Doc<"microAppCommits"> | null> {
  return await ctx.db
    .query("microAppCommits")
    .withIndex("by_app_sha", (q) => q.eq("appId", appId).eq("sha", sha))
    .first();
}

export const recordTurn = mutation({
  args: {
    secret: v.string(),
    sessionId: v.id("microAppSessions"),
    sha: v.string(),
    message: v.string(),
    files: v.array(v.string()),
    // The saved version this one was made on (null: none yet) and where its
    // bundle was put (repoUrls, `own`); both absent from an older Flue.
    parent: v.optional(v.union(v.string(), v.null())),
    bundle: v.optional(v.string()),
    ...versionFields,
  },
  handler: async (ctx, { secret, sessionId, bundle, ...version }): Promise<Saved | null> => {
    requireServerSecret(secret);
    const { session, app } = await sessionAndApp(ctx, sessionId);
    if (bundle !== undefined && !bundle.startsWith(repoPrefix(app._id))) throw new ConvexError("That is not where this app's code is kept");
    const saved = await saveVersion(ctx, app, session, { ...version, bundle: bundle ?? oldRepoKey(app._id) });
    if (version.parent !== undefined) return saved;
    // An older Flue takes any answer for a yes.
    if ("refused" in saved) throw new ConvexError("The app has a newer version than this one was made on");
    return null;
  },
});

/** A cloud turn starts, or is still going: refused while the app is being worked on from a Mac. With the newest version, for the sandbox to start from. */
export const claimTurn = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }): Promise<{ ok: true; until: number; head: string | null } | { ok: false; by: string; until: number }> => {
    requireServerSecret(secret);
    const { session } = await sessionAndApp(ctx, sessionId);
    const claim = await takeClaim(ctx, session, { by: "cloud" });
    return claim.ok ? { ...claim, head: session.headCommit ?? null } : claim;
  },
});

export const releaseTurn = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }): Promise<null> => {
    requireServerSecret(secret);
    // Also for an app that was deleted meanwhile.
    const session = await ctx.db.get(sessionId);
    if (session) await dropClaim(ctx, session, { by: "cloud" });
    return null;
  },
});

/**
 * From the builder's host, once it has set Clerk up in an app
 * (add_user_sign_in): the temporary development
 * keys Clerk's CLI made become the app's preview values, unless the owner
 * set their own, and the claim token is kept for the owner to take the
 * Clerk app into their own account.
 */
export const setUserSignIn = mutation({
  args: {
    secret: v.string(),
    sessionId: v.id("microAppSessions"),
    publishableKey: v.string(),
    secretKey: v.string(),
    claimToken: v.optional(v.string()),
  },
  handler: async (ctx, { secret, sessionId, publishableKey, secretKey, claimToken }) => {
    requireServerSecret(secret);
    const { app } = await sessionAndApp(ctx, sessionId);
    if (!/^pk_(test|live)_[A-Za-z0-9$_-]+$/.test(publishableKey) || !/^sk_(test|live)_[A-Za-z0-9]+$/.test(secretKey)) {
      throw new ConvexError("Those are not Clerk keys");
    }
    for (const [name, value] of [
      ["CLERK_PUBLISHABLE_KEY", publishableKey],
      ["CLERK_SECRET_KEY", secretKey],
    ] as const) {
      const existing = await ctx.db
        .query("microAppSecrets")
        .withIndex("by_app_space_name", (q) => q.eq("appId", app._id).eq("space", "preview").eq("name", name))
        .unique();
      if (existing) continue;
      await putSecret(ctx, { appId: app._id, space: "preview", name, cipher: await sealForApp(ctx, app._id, value), source: "owner" });
    }
    await ctx.db.patch(app._id, {
      userSignIn: { provider: "clerk", ...(claimToken ? { claimToken: claimToken.slice(0, 200) } : {}), at: Date.now() },
      updatedAt: Date.now(),
    });
    await refreshPreviewSoon(ctx, app);
    return null;
  },
});

const MAX_NEEDED_SECRETS = 30;

/** The longest README kept: plenty for one that is concise, as it should be. */
export const MAX_README = 20_000;

/** A README as kept: trimmed, cut to size, and absent when empty. */
export function cleanReadme(text: string | null): string | undefined {
  const trimmed = text?.trim();
  return trimmed ? trimmed.slice(0, MAX_README) : undefined;
}

export const setDataModel = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions"), dataModel: v.string() },
  handler: async (ctx, { secret, sessionId, dataModel }) => {
    requireServerSecret(secret);
    const { session } = await sessionAndApp(ctx, sessionId);
    if (dataModel.length > MAX_DATA_MODEL) throw new ConvexError("The data model summary is too long");
    if (dataModel === session.dataModel) return null;
    // Building never waits for it. An update of a published app whose data
    // model changed asks its owner to confirm the new one (releases.release).
    await ctx.db.patch(session._id, { dataModel, updatedAt: Date.now() });
    return null;
  },
});

/**
 * The preview sandbox and its address. The sandbox takes no public traffic:
 * the gateway reaches it with the headers its provider asks for,
 * kept encrypted. A sandbox reported without any clears the old sandbox's.
 */
export const setPreview = mutation({
  args: {
    secret: v.string(),
    sessionId: v.id("microAppSessions"),
    sandboxId: v.string(),
    previewUrl: v.string(),
    trafficHeaders: v.optional(v.record(v.string(), v.string())),
    // From a builder's host of before there was a choice of provider.
    trafficToken: v.optional(v.string()),
  },
  handler: async (ctx, { secret, sessionId, sandboxId, previewUrl, trafficHeaders, trafficToken }) => {
    requireServerSecret(secret);
    const { session, app } = await sessionAndApp(ctx, sessionId);
    const traffic = trafficHeaders ? JSON.stringify(trafficHeaders) : trafficToken;
    const previewTrafficCipher = traffic ? await sealForApp(ctx, app._id, traffic) : undefined;
    await ctx.db.patch(session._id, {
      sandboxId,
      previewUrl,
      previewTrafficCipher,
      // Seen in another sandbox: before a first saved version, a new one
      // starts from the bare starter again.
      ...(sandboxId === session.sandboxId ? {} : { firstPageAt: undefined }),
      updatedAt: Date.now(),
    });
    return null;
  },
});

/**
 * Whether the app's own first page works in the preview, as the builder's
 * host sees it during the first build (Flue: sandboxes/app-first-page.ts).
 * Only until the first saved version, and only from the sandbox the
 * preview is on: a late word about an old one changes nothing.
 */
export const setFirstPage = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions"), sandboxId: v.string(), works: v.boolean() },
  handler: async (ctx, { secret, sessionId, sandboxId, works }) => {
    requireServerSecret(secret);
    const { session } = await sessionAndApp(ctx, sessionId);
    if (session.headCommit || session.sandboxId !== sandboxId) return null;
    if (works === Boolean(session.firstPageAt)) return null;
    await ctx.db.patch(session._id, { firstPageAt: works ? Date.now() : undefined });
    return null;
  },
});

/**
 * The builder names the app (its name_app tool), from what the app is for.
 * Until the app's first release the address follows the name, and what was
 * made for the old address is moved to the new one: each space's
 * CASURO_APP_ORIGIN, and its bucket's CORS rules (in the background). Once a
 * release exists the address is the one people have, and only the name
 * changes.
 */
export const nameApp = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions"), name: v.string() },
  handler: async (ctx, { secret, sessionId, name }): Promise<{ name: string; slug: string; addressChanged: boolean }> => {
    requireServerSecret(secret);
    const { app } = await sessionAndApp(ctx, sessionId);
    const clean = cleanName(name);
    const released = await ctx.db
      .query("microAppReleases")
      .withIndex("by_app_number", (q) => q.eq("appId", app._id))
      .first();
    const before = app.slug;
    const slug = released || slugFromName(clean) === before ? before : await uniqueSlug(ctx, clean);
    const addressChanged = slug !== before;
    await ctx.db.patch(app._id, { name: clean, slug, updatedAt: Date.now() });
    const domain = appsDomain();
    // Provisioning not done yet uses the new address when it runs.
    if (addressChanged && domain && app.infra) {
      for (const space of ["live", "preview"] as const) {
        await putSecret(ctx, {
          appId: app._id,
          space,
          name: "CASURO_APP_ORIGIN",
          cipher: await sealForApp(ctx, app._id, `https://${spaceHost(slug, space, domain)}`),
          source: "platform",
        });
      }
      await ctx.scheduler.runAfter(0, internal.microApps.builder.moveOrigins, { appId: app._id, slug });
    }
    return { name: clean, slug, addressChanged };
  },
});

/** Each space's bucket accepts uploads from the app's new address. */
export const moveOrigins = internalAction({
  args: { appId: v.id("microApps"), slug: v.string() },
  handler: async (_ctx, { appId, slug }) => {
    const domain = appsDomain();
    if (!domain) return null;
    const files = providersFromEnv().files;
    for (const space of ["live", "preview"] as const) {
      await files.setOrigins({ appId, space, origins: [`https://${spaceHost(slug, space, domain)}`] });
    }
    return null;
  },
});

// The app's cover (schema: microApps.cover). The host uploads the picture
// straight to file storage and names it here; the card shows it from
// storage's own address, which nobody can guess.
const COVER_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_COVER_BYTES = 5 * 1024 * 1024;

/** A one-time URL the Flue host uploads one cover to. */
export const coverUploadUrl = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }): Promise<string> => {
    requireServerSecret(secret);
    await sessionAndApp(ctx, sessionId);
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Makes an uploaded picture the app's cover, once the file is seen to be a
 * picture of a size that is kept; anything else is deleted from storage and
 * refused, so the host's secret cannot park other files at an address the
 * Apps page links to. The cover it replaces is deleted.
 */
export async function keepCover(
  ctx: MutationCtx,
  app: Doc<"microApps">,
  { storageId, commit, recipe, path }: { storageId: Id<"_storage">; commit?: string; recipe?: number; path?: string },
): Promise<void> {
  const file = await ctx.db.system.get(storageId);
  const url = file ? await ctx.storage.getUrl(storageId) : null;
  if (!file || !url) throw new ConvexError("The cover is not in storage");
  if (!COVER_TYPES.includes(file.contentType ?? "") || file.size > MAX_COVER_BYTES) {
    await ctx.storage.delete(storageId);
    throw new ConvexError("Not a picture that can be an app's cover");
  }
  const previous = app.cover?.storageId;
  await ctx.db.patch(app._id, {
    cover: {
      storageId,
      url,
      at: Date.now(),
      ...(commit ? { commit } : {}),
      ...(recipe !== undefined ? { recipe } : {}),
      ...(path ? { path } : {}),
    },
  });
  if (previous && previous !== storageId) await ctx.storage.delete(previous).catch(() => undefined);
}

export const setCover = mutation({
  args: {
    secret: v.string(),
    sessionId: v.id("microAppSessions"),
    storageId: v.id("_storage"),
    commit: v.optional(v.string()),
    recipe: v.optional(v.number()),
    path: v.optional(v.string()),
  },
  handler: async (ctx, { secret, sessionId, storageId, commit, recipe, path }) => {
    requireServerSecret(secret);
    const { app } = await sessionAndApp(ctx, sessionId);
    await keepCover(ctx, app, { storageId, commit, recipe, path });
    return null;
  },
});

/**
 * What the gateway needs to route `<slug>--preview` (http.ts, GET route
 * with space=preview): the sandbox's address, the preview space's gateway
 * secret and the sandbox's traffic token, both still encrypted. Live while
 * the session has a sandbox address, draft otherwise. Null for an unknown
 * or deleted app, one whose account no longer has Apps, or one without a
 * preview gateway secret.
 */
export const previewRoute = internalQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const app = await ctx.db
      .query("microApps")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!app || app.status === "deleted" || !microAppsEnabled(app.organizationId)) return null;
    const secret = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) =>
        q.eq("appId", app._id).eq("space", "preview").eq("name", "CASURO_GATEWAY_SECRET")
      )
      .unique();
    if (!secret) return null;
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    const origin = session?.previewUrl ?? null;
    return {
      appId: app._id,
      name: app.name,
      status: origin ? ("live" as const) : ("draft" as const),
      origin,
      gatewaySecretCipher: secret.cipher,
      trafficCipher: session?.previewTrafficCipher ?? null,
      // The latest saved version's job routes: only Casuro's clock calls them.
      jobPaths: (app.jobs ?? []).map((job) => job.path),
      webhooks: jobsWin(openWebhooks(app, "preview", null), app.jobs ?? []),
    };
  },
});

export const releaseState = internalQuery({
  args: { releaseId: v.id("microAppReleases") },
  handler: async (ctx, { releaseId }) => {
    const release = await ctx.db.get(releaseId);
    if (!release) return null;
    const app = await ctx.db.get(release.appId);
    if (!app || app.status === "deleted") return null;
    const cipher = async (name: string) =>
      (
        await ctx.db
          .query("microAppSecrets")
          .withIndex("by_app_space_name", (q) => q.eq("appId", app._id).eq("space", "live").eq("name", name))
          .unique()
      )?.cipher ?? null;
    return {
      release,
      app,
      databaseUrlCipher: await cipher("DATABASE_URL"),
      deployTokenCipher: await cipher(FLY_DEPLOY_TOKEN),
    };
  },
});

/**
 * What the release job needs, decrypted: the Fly app and its deploy token
 * to push the image, the repository to check out, live's database address
 * for the restore point, and a fresh branch of live to try the migrations
 * on first.
 */
export const releaseContext = action({
  args: { secret: v.string(), releaseId: v.id("microAppReleases") },
  handler: async (
    ctx,
    { secret, releaseId }
  ): Promise<{
    appId: Id<"microApps">;
    number: number;
    commit: string;
    tag: string;
    flyApp: string;
    deployToken: string;
    repoGetUrl: string;
    live: { databaseUrl: string };
    scratchDatabaseUrl: string;
  }> => {
    requireServerSecret(secret);
    const state: {
      release: Doc<"microAppReleases">;
      app: Doc<"microApps">;
      databaseUrlCipher: string | null;
      deployTokenCipher: string | null;
    } | null = await ctx.runQuery(internal.microApps.builder.releaseState, { releaseId });
    if (!state) throw new ConvexError("Release not found");
    const { release, app } = state;
    if (release.status !== "building" && release.status !== "migrating") {
      throw new ConvexError(`Release ${release.number} is ${release.status}`);
    }
    if (!app.infra || !state.databaseUrlCipher || !state.deployTokenCipher) throw new ConvexError("This app is not set up");
    const providers = providersFromEnv();
    const scratch = await providers.databases.createBranch({
      projectId: app.infra.database.projectId,
      parentBranchId: app.infra.database.liveBranchId,
      name: `release-${release.number}`,
    });
    // Recorded on the release, so it is deleted when the release ends.
    await ctx.runMutation(internal.microApps.releases.recordScratch, { releaseId, branchId: scratch.branchId });
    return {
      appId: app._id,
      number: release.number,
      commit: release.commit,
      tag: release.tag,
      flyApp: app.infra.machine.appName,
      deployToken: await decryptSecret(state.deployTokenCipher, lockLookup(ctx)),
      repoGetUrl: await providers.files.presignGet({ key: app.repo.key }),
      live: { databaseUrl: await decryptSecret(state.databaseUrlCipher, lockLookup(ctx)) },
      scratchDatabaseUrl: scratch.connectionUri,
    };
  },
});

/**
 * The release job's progress: built (with the image), migrated (with the
 * restore point taken first), or failed (with the restore point when live
 * was already being migrated). A step that does not follow from
 * the release's current status is refused, so a late or repeated report
 * cannot move a release backwards.
 */
/**
 * From the release job: the next piece of what the release printed. The
 * job has already taken credentials out. A piece already there is left as
 * it is (a retried call), and a log past its limit takes no more.
 */
export const appendReleaseLog = mutation({
  args: { secret: v.string(), releaseId: v.id("microAppReleases"), seq: v.number(), text: v.string() },
  handler: async (ctx, { secret, releaseId, seq, text }) => {
    requireServerSecret(secret);
    const release = await ctx.db.get(releaseId);
    if (!release) throw new ConvexError("Release not found");
    if (!Number.isInteger(seq) || seq < 0 || seq >= RELEASE_LOG_PIECES || !text) return null;
    const existing = await ctx.db
      .query("microAppReleaseLogs")
      .withIndex("by_release_seq", (q) => q.eq("releaseId", releaseId).eq("seq", seq))
      .unique();
    if (existing) return null;
    await ctx.db.insert("microAppReleaseLogs", {
      releaseId,
      appId: release.appId,
      seq,
      text: text.slice(0, RELEASE_LOG_PIECE_CHARS),
      at: Date.now(),
    });
    return null;
  },
});

export const reportRelease = mutation({
  args: {
    secret: v.string(),
    releaseId: v.id("microAppReleases"),
    step: v.union(v.literal("built"), v.literal("migrated"), v.literal("failed")),
    image: v.optional(v.string()),
    restorePoint: v.optional(v.number()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { secret, releaseId, step, image, restorePoint, error }) => {
    requireServerSecret(secret);
    const release = await ctx.db.get(releaseId);
    if (!release) throw new ConvexError("Release not found");
    const now = Date.now();
    if (step === "failed") {
      // A job that took the restore point and then failed migrating live
      // reports it, so live's database goes back to it.
      if (restorePoint !== undefined && release.status === "migrating" && release.restorePoint === undefined) {
        await ctx.db.patch(releaseId, { restorePoint, updatedAt: now });
      }
      await failRelease(ctx, releaseId, error?.trim() || "The release failed");
      return null;
    }
    if (step === "built") {
      if (release.status !== "building") throw new ConvexError(`Release ${release.number} is ${release.status}, not building`);
      if (!image?.trim()) throw new ConvexError("A built release names its image");
      await ctx.db.patch(releaseId, { status: "migrating", image: image.trim(), updatedAt: now });
      return null;
    }
    if (release.status !== "migrating") throw new ConvexError(`Release ${release.number} is ${release.status}, not migrating`);
    await ctx.db.patch(releaseId, { status: "starting", restorePoint, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.microApps.releases.activate, { releaseId });
    return null;
  },
});
