import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { spendBlockedReason } from "../billing/credits";
import { requireServerSecret } from "../lib/serverSecret";
import { flueTarget } from "../mates/routines";
import { appManagerOrGone, isAppManager } from "./access";
import { mutateAs, queryAs, signedInAs } from "./actAs";
import * as apps from "./apps";
import { choice, setChoice } from "./builderModel";
import { microAppsEnabled } from "./flag";
import * as github from "./github";
import * as jobs from "./jobs";
import { askBuilder, builderAsked, builderTurnEnded } from "./mateAsks";
import * as members from "./members";
import * as playbooks from "./playbooks";
import { changeVisibility } from "./publicApps";
import * as releases from "./releases";
import * as secrets from "./secrets";
import { requireAllowed } from "../mates/locked";

// Apps, for a mate: everything its owner can do on the
// Apps pages, done from their conversation. The mate's host calls these
// with the server secret and the mate's id; each acts for the mate's owner,
// in the mate's own account, and runs the page's own function as that
// person (actAs.ts), so the rules are the page's.
//
// One thing is left out on purpose: the value of a secret. A value the
// mate could read or carry would pass through a model and stay in the
// conversation. The mate sees which keys an app needs and which are set;
// the owner types a value into the app's card in the chat, which saves it
// straight to Casuro.

type Ctx = QueryCtx | MutationCtx;
type App = Doc<"microApps">;
const caller = { secret: v.string(), mateId: v.id("mates") };
/** Whether the mate's owner's own message started the turn that asks, as its host saw it; absent (an older host) counts as no. */
const ownerAsked = v.optional(v.boolean());
const MAX_ASK = 12_000;
const MAX_LOG = 12_000;

async function ownerOf(ctx: Ctx, secret: string, mateId: Id<"mates">) {
  requireServerSecret(secret);
  const mate = await ctx.db.get(mateId);
  const user = mate ? await ctx.db.get(mate.ownerId) : null;
  if (!mate || !user) throw new ConvexError("Mate not found");
  requireAllowed(mate);
  if (!microAppsEnabled(mate.organizationId)) throw new ConvexError("Apps is not enabled");
  return { mate, user };
}

/** The account's apps this person may manage, newest first. */
export async function managedApps(ctx: Ctx, user: Doc<"users">, organizationId: Id<"organizations">): Promise<App[]> {
  const rows = await ctx.db
    .query("microApps")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .order("desc")
    .take(200);
  const mine: App[] = [];
  for (const app of rows) if (app.status !== "deleted" && (await isAppManager(ctx, app, user._id))) mine.push(app);
  return mine;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The one app a name, address or id means; else an error that names the candidates. */
export function matchApp(mine: App[], wanted: string): App {
  if (mine.length === 0) throw new ConvexError("There are no apps yet");
  const exact = mine.find((app) => app._id === wanted.trim() || same(app.slug, wanted));
  if (exact) return exact;
  const named = mine.filter((app) => same(app.name, wanted));
  if (named.length === 1) return named[0];
  const list = (named.length ? named : mine).slice(0, 30).map((app) => `${app.name} (${app._id})`).join(", ");
  throw new ConvexError(named.length ? `${named.length} apps have that name; use an id: ${list}` : `No app is called "${wanted}". The apps: ${list}`);
}

export async function appFor(ctx: Ctx, secret: string, mateId: Id<"mates">, wanted: string) {
  const { mate, user } = await ownerOf(ctx, secret, mateId);
  const app = matchApp(await managedApps(ctx, user, mate.organizationId), wanted);
  const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
  if (!session) throw new ConvexError("This app has no builder yet");
  return { mate, user, app, session };
}

const BUILDER_STATE = { setup: "being set up", sending: "starting", working: "working on what you asked" } as const;
/** An ask nobody answered for this long lost its ending: the app is not shown as busy for ever. */
const ASK_STALE_MS = 3 * 60 * 60 * 1000;

/** Where an app stands, in one small record. */
export async function appOverview(ctx: Ctx, app: App) {
  const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
  const live = app.liveReleaseId ? await ctx.db.get(app.liveReleaseId) : null;
  const latest = await ctx.db
    .query("microAppReleases")
    .withIndex("by_app_number", (q) => q.eq("appId", app._id))
    .order("desc")
    .first();
  return {
    id: app._id,
    name: app.name,
    status: app.status,
    visibility: app.visibility,
    // Where people open it, once it is published.
    url: live ? apps.appUrl(app.slug) : null,
    builder: session?.mateAsk && Date.now() - session.mateAsk.at < ASK_STALE_MS ? BUILDER_STATE[session.mateAsk.state] : "idle",
    built: Boolean(session?.headCommit),
    publishedVersion: live?.number ?? null,
    unpublishedChanges: Boolean(session?.headCommit && session.headCommit !== live?.commit),
    lastPublish: latest ? { version: latest.number, status: latest.status, error: latest.error ?? null } : null,
    publicCheck: app.launch ? { state: app.launch.state, reasons: app.launch.reasons ?? [] } : null,
    takenDown: app.takenDown?.reason ?? null,
    setupError: app.provisionError ?? null,
    updatedAt: app.updatedAt,
  };
}

export async function overviewsOf(ctx: Ctx, user: Doc<"users">, organizationId: Id<"organizations">) {
  return await Promise.all((await managedApps(ctx, user, organizationId)).map((app) => appOverview(ctx, app)));
}

/** Every app the mate's owner manages. */
export const list = query({
  args: caller,
  handler: async (ctx, { secret, mateId }) => {
    const { mate, user } = await ownerOf(ctx, secret, mateId);
    return await overviewsOf(ctx, user, mate.organizationId);
  },
});

/** The keys an app's code reads, and in which spaces each has a value the app gets. Never a value. */
async function keysOf(ctx: Ctx, app: App) {
  const rows = await ctx.db
    .query("microAppSecrets")
    .withIndex("by_app_space_name", (q) => q.eq("appId", app._id))
    .take(400);
  const owned = rows.filter((r) => r.source === "owner");
  const needed = app.neededSecrets ?? [];
  const has = (name: string, space: "live" | "preview") => owned.some((r) => r.name === name && r.space === space && !secrets.isHeld(r, needed));
  const names = new Set([...needed.map((s) => s.name), ...owned.map((r) => r.name)]);
  return [...names].map((name) => {
    const declared = needed.find((s) => s.name === name);
    const held = owned.find((r) => r.name === name && secrets.isHeld(r, needed));
    return {
      name,
      description: declared?.description ?? null,
      sentTo: declared?.host ?? null,
      needed: Boolean(declared),
      preview: has(name, "preview"),
      live: has(name, "live"),
      // It is there, but was given for this host: the owner has not agreed to the new one.
      ...(held?.sentTo ? { givenFor: held.sentTo } : {}),
    };
  });
}

const lacks = (key: { needed: boolean; preview: boolean; live: boolean }) => key.needed && !(key.preview && key.live);

async function changesOf(ctx: Ctx, user: Doc<"users">, app: App) {
  const { page } = await queryAs(ctx, user, apps.commits, { appId: app._id });
  return page.map((c) => ({ at: new Date(c.at).toISOString(), commit: c.sha, what: c.message.slice(0, 600) }));
}

/** Where an app stands, with what it is missing and what changed last. */
export async function statusOf(ctx: Ctx, user: Doc<"users">, app: App) {
  return {
    ...(await appOverview(ctx, app)),
    missingKeys: (await keysOf(ctx, app)).filter(lacks).map((k) => k.name),
    latestChanges: (await changesOf(ctx, user, app)).slice(0, 5),
  };
}

export const SECTIONS = ["history", "people", "jobs", "keys", "data_model", "readme", "github", "playbook", "settings", "publish_log"] as const;
const section = v.union(...SECTIONS.map((name) => v.literal(name)));

/** Everything the app's pages show about it: its overview and latest changes, and the sections asked for. */
export const details = query({
  args: { ...caller, app: v.string(), sections: v.optional(v.array(section)), version: v.optional(v.number()) },
  handler: async (ctx, { secret, mateId, app: wanted, sections = [], version }) => {
    const { user, app, session } = await appFor(ctx, secret, mateId, wanted);
    const appId = app._id;
    const ask = new Set(sections);
    const releasesOf = async () =>
      await ctx.db
        .query("microAppReleases")
        .withIndex("by_app_number", (q) => q.eq("appId", appId))
        .order("desc")
        .take(20);
    const publishLog = async () => {
      const found = await releasesOf();
      const release = version === undefined ? found[0] : found.find((r) => r.number === version);
      if (!release) return null;
      const log = await queryAs(ctx, user, releases.logs, { releaseId: release._id });
      return { version: release.number, status: release.status, error: release.error ?? null, log: (log?.text ?? "").slice(-MAX_LOG) };
    };
    const settings = async () => {
      const open = await queryAs(ctx, user, apps.get, { appId });
      const picked = await queryAs(ctx, user, choice, { appId });
      return {
        address: app.slug,
        coverPage: app.coverPath ?? "/",
        builderModel: picked?.model ?? null,
        builderThinking: picked?.thinkingLevel ?? null,
        models: (picked?.options ?? []).map((o) => ({ id: o.id, label: o.label })),
        webhooks: open?.webhooks ?? null,
      };
    };
    return {
      ...(await statusOf(ctx, user, app)),
      ...(ask.has("history")
        ? {
            history: {
              changes: await changesOf(ctx, user, app),
              versions: (await releasesOf()).map((r) => ({
                version: r.number,
                status: r.status,
                at: new Date(r.createdAt).toISOString(),
                commit: r.commit,
                error: r.error ?? null,
              })),
            },
          }
        : {}),
      ...(ask.has("people") ? { people: await queryAs(ctx, user, members.listMembers, { appId }) } : {}),
      ...(ask.has("jobs") ? { jobs: await queryAs(ctx, user, jobs.forApp, { appId }) } : {}),
      ...(ask.has("keys") ? { keys: await keysOf(ctx, app) } : {}),
      ...(ask.has("data_model") ? { dataModel: session.dataModel ?? null } : {}),
      ...(ask.has("readme") ? { readme: app.readme ?? null } : {}),
      ...(ask.has("github") ? { github: await queryAs(ctx, user, github.forApp, { appId }) } : {}),
      ...(ask.has("playbook") ? { playbook: await queryAs(ctx, user, playbooks.forApp, { appId }) } : {}),
      ...(ask.has("settings") ? { settings: await settings() } : {}),
      ...(ask.has("publish_log") ? { publishLog: await publishLog() } : {}),
    };
  },
});

/** The library an app can be started from, as the Apps page shows it. */
export const library = query({
  args: caller,
  handler: async (ctx, { secret, mateId }) => {
    const { mate, user } = await ownerOf(ctx, secret, mateId);
    const shelf = await queryAs(ctx, user, playbooks.list, { organizationId: mate.organizationId });
    return shelf.map(({ _id, title, about, by, uses }) => ({ id: _id, title, about, by, uses }));
  },
});

// ---------------------------------------------------------------------------
// Building

async function requireCredits(ctx: Ctx, mate: Doc<"mates">, user: Doc<"users">): Promise<void> {
  const blocked = await spendBlockedReason(ctx, mate.organizationId, user._id);
  if (blocked) throw new ConvexError(blocked);
}

function cleanAsk(message: string): string {
  const clean = message.trim();
  if (!clean) throw new ConvexError("Say what to build");
  if (clean.length > MAX_ASK) throw new ConvexError(`Say it in at most ${MAX_ASK} characters`);
  return clean;
}

/** The app this very tool call already made, when it is run again after a restart. */
async function madeBy(ctx: Ctx, user: Doc<"users">, callId: string) {
  const recent = await ctx.db
    .query("microApps")
    .withIndex("by_creator", (q) => q.eq("createdBy", user._id))
    .order("desc")
    .take(5);
  for (const app of recent) {
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    if (session?.mateAsk?.callId === callId) return { appId: app._id, sessionId: session._id, name: app.name };
  }
  return null;
}

/** A new app, built by its builder as this mate. */
export const build = mutation({
  args: { ...caller, name: v.string(), brief: v.string(), callId: v.string(), ownerAsked },
  handler: async (ctx, { secret, mateId, name, brief, callId, ownerAsked: asked }) => {
    const { mate, user } = await ownerOf(ctx, secret, mateId);
    const again = await madeBy(ctx, user, callId);
    if (again) return again;
    const message = cleanAsk(brief);
    await apps.requireAppCreator(signedInAs(ctx, user), mate.organizationId);
    await requireCredits(ctx, mate, user);
    const { appId, sessionId } = await apps.createAppRecords(ctx, { organizationId: mate.organizationId, userId: user._id, name, mateId });
    await ctx.db.patch(sessionId, { mateAsk: { mateId, state: "setup", message, ownerAsked: asked === true, callId, at: Date.now() } });
    const app = await ctx.db.get(appId);
    return { appId, sessionId, name: app?.name ?? name };
  },
});

export const starter = internalQuery({
  args: { ...caller, callId: v.string() },
  handler: async (ctx, { secret, mateId, callId }) => {
    const { mate, user } = await ownerOf(ctx, secret, mateId);
    const again = await madeBy(ctx, user, callId);
    if (!again) await requireCredits(ctx, mate, user);
    return { again, organizationId: mate.organizationId, userId: user._id };
  },
});

export const firstAsk = internalMutation({
  args: { sessionId: v.id("microAppSessions"), mateId: v.id("mates"), message: v.string(), callId: v.string(), ownerAsked: v.boolean() },
  handler: async (ctx, { sessionId, mateId, message, callId, ownerAsked: asked }): Promise<string> => {
    const session = await ctx.db.get(sessionId);
    const app = session ? await ctx.db.get(session.appId) : null;
    if (!session || !app) throw new ConvexError("The app could not be created");
    // The mate sends the first message, not the page that opens the chat.
    await ctx.db.patch(sessionId, { pendingPrompt: undefined, mateAsk: { mateId, state: "setup", callId, at: Date.now() } });
    const fresh = await ctx.db.get(sessionId);
    if (fresh) await askBuilder(ctx, app, fresh, mateId, message, callId, asked);
    return app.name;
  },
});

/** A new app that starts as a copy of a playbook. */
export const buildFromPlaybook = action({
  args: { ...caller, playbookId: v.id("microAppPlaybooks"), brief: v.optional(v.string()), callId: v.string(), ownerAsked },
  handler: async (ctx, { secret, mateId, playbookId, brief, callId, ownerAsked: asked }): Promise<{ appId: Id<"microApps">; sessionId: Id<"microAppSessions">; name: string }> => {
    requireServerSecret(secret);
    const message = brief?.trim() ? cleanAsk(brief) : playbooks.PLAYBOOK_FIRST_MESSAGE;
    const start: {
      again: { appId: Id<"microApps">; sessionId: Id<"microAppSessions">; name: string } | null;
      organizationId: Id<"organizations">;
      userId: Id<"users">;
    } = await ctx.runQuery(internal.microApps.forMates.starter, { secret, mateId, callId });
    if (start.again) return start.again;
    const made = await playbooks.startApp(ctx, { organizationId: start.organizationId, playbookId, mateId, asUser: start.userId });
    const name: string = await ctx.runMutation(internal.microApps.forMates.firstAsk, {
      sessionId: made.sessionId,
      mateId,
      message,
      callId,
      ownerAsked: asked === true,
    });
    return { ...made, name };
  },
});

/** A change, a question or an answer for the app's builder. */
export const change = mutation({
  args: { ...caller, app: v.string(), message: v.string(), callId: v.string(), ownerAsked },
  handler: async (ctx, { secret, mateId, app: wanted, message, callId, ownerAsked: asked }) => {
    const { mate, user, app, session } = await appFor(ctx, secret, mateId, wanted);
    await requireCredits(ctx, mate, user);
    const state = await askBuilder(ctx, app, session, mateId, cleanAsk(message), callId, asked === true);
    return { appId: app._id, name: app.name, state };
  },
});

export const stopping = internalMutation({
  args: { ...caller, app: v.string() },
  handler: async (ctx, { secret, mateId, app: wanted }) => {
    const { app, session } = await appFor(ctx, secret, mateId, wanted);
    await ctx.db.patch(session._id, { mateAsk: undefined });
    return { appId: app._id, name: app.name, sessionId: session._id };
  },
});

/** Stops what the app's builder is doing; what it already saved stays. */
export const stop = action({
  args: { ...caller, app: v.string() },
  handler: async (ctx, args): Promise<{ appId: Id<"microApps">; name: string }> => {
    const { sessionId, ...app }: { appId: Id<"microApps">; name: string; sessionId: Id<"microAppSessions"> } = await ctx.runMutation(
      internal.microApps.forMates.stopping,
      args,
    );
    const target = flueTarget();
    if (!target) throw new ConvexError("The builder is not configured");
    const res = await fetch(`${target.url}/agents/micro-app-builder/${encodeURIComponent(sessionId)}/abort`, {
      method: "POST",
      headers: target.token ? { Authorization: `Bearer ${target.token}` } : {},
    });
    // 404 is a builder nobody has spoken to yet: there is nothing to stop.
    if (!res.ok && res.status !== 404) throw new ConvexError(`The builder could not be stopped (HTTP ${res.status})`);
    return app;
  },
});

// ---------------------------------------------------------------------------
// Running it

const operation = v.union(
  v.object({ do: v.literal("publish"), acceptDataModel: v.optional(v.boolean()) }),
  v.object({ do: v.literal("restore_version"), version: v.number() }),
  v.object({ do: v.literal("pause") }),
  v.object({ do: v.literal("resume") }),
  v.object({ do: v.literal("make_public") }),
  v.object({ do: v.literal("make_private") }),
  v.object({ do: v.literal("rename"), name: v.string() }),
  v.object({ do: v.literal("invite"), email: v.string(), role: v.union(v.literal("admin"), v.literal("member")) }),
  v.object({ do: v.literal("remove_person"), email: v.string() }),
  v.object({ do: v.literal("run_job"), path: v.string() }),
  v.object({ do: v.literal("remove_key"), name: v.string(), space: v.union(v.literal("live"), v.literal("preview")) }),
  v.object({ do: v.literal("rotate_token"), space: v.union(v.literal("live"), v.literal("preview")) }),
  v.object({ do: v.literal("retry_setup") }),
  v.object({ do: v.literal("retry_github") }),
  v.object({ do: v.literal("disconnect_github") }),
  v.object({ do: v.literal("remove_playbook") }),
  v.object({ do: v.literal("set_cover_page"), path: v.string() }),
  v.object({
    do: v.literal("set_builder_model"),
    model: v.optional(v.string()),
    thinkingLevel: v.optional(v.union(v.literal("off"), v.literal("minimal"), v.literal("low"), v.literal("medium"), v.literal("high"))),
  }),
  v.object({ do: v.literal("delete") }),
);

/** One thing the owner can do on the app's pages, done for them. Answers with what is so now. */
export const manage = mutation({
  args: { ...caller, app: v.string(), operation },
  handler: async (ctx, { secret, mateId, app: wanted, operation: op }) => {
    const { user, app } = await appFor(ctx, secret, mateId, wanted);
    const appId = app._id;
    const byNumber = async (number: number) =>
      await ctx.db
        .query("microAppReleases")
        .withIndex("by_app_number", (q) => q.eq("appId", appId).eq("number", number))
        .first();
    let note: string | null = null;
    switch (op.do) {
      case "publish": {
        const before = await appOverview(ctx, app);
        if (before.lastPublish && ["building", "migrating", "starting"].includes(before.lastPublish.status)) {
          throw new ConvexError(`Version ${before.lastPublish.version} is still being published`);
        }
        if (app.status === "live" && !before.unpublishedChanges && before.publishedVersion !== null) {
          note = `Version ${before.publishedVersion} is already live and nothing newer is saved.`;
          break;
        }
        const { releaseId } = await mutateAs(ctx, user, releases.release, {
          appId,
          ...(op.acceptDataModel ? { acceptDataModel: true } : {}),
        });
        await ctx.db.patch(releaseId, { askedByMate: mateId });
        break;
      }
      case "restore_version": {
        const target = await byNumber(op.version);
        if (!target) throw new ConvexError(`There is no version ${op.version}`);
        const { releaseId } = await mutateAs(ctx, user, releases.rollback, { appId, releaseId: target._id });
        await ctx.db.patch(releaseId, { askedByMate: mateId });
        break;
      }
      case "pause":
        await mutateAs(ctx, user, apps.pause, { appId });
        break;
      case "resume":
        await mutateAs(ctx, user, apps.resume, { appId });
        break;
      case "make_public": {
        await changeVisibility(ctx, app, user._id, "public");
        const now = await ctx.db.get(appId);
        if (now?.launch?.state === "checking") await ctx.db.patch(appId, { launch: { ...now.launch, askedByMate: mateId } });
        break;
      }
      case "make_private":
        await changeVisibility(ctx, app, user._id, "private");
        break;
      case "rename":
        await mutateAs(ctx, user, apps.rename, { appId, name: op.name });
        break;
      case "invite":
        await mutateAs(ctx, user, members.invite, { appId, email: op.email, role: op.role });
        break;
      case "remove_person": {
        const people = await queryAs(ctx, user, members.listMembers, { appId });
        const person = people.find((p) => same(p.email, op.email));
        if (!person) throw new ConvexError(`${op.email} is not invited to this app`);
        await mutateAs(ctx, user, members.removeMember, { appId, memberId: person._id });
        break;
      }
      case "run_job":
        await mutateAs(ctx, user, jobs.runNow, { appId, path: op.path });
        break;
      case "remove_key":
        await mutateAs(ctx, user, secrets.deleteSecret, { appId, space: op.space, name: op.name });
        break;
      case "rotate_token":
        await mutateAs(ctx, user, apps.rotateToken, { appId, space: op.space });
        break;
      case "retry_setup":
        await mutateAs(ctx, user, apps.retrySetup, { appId });
        break;
      case "retry_github":
        await mutateAs(ctx, user, github.retry, { appId });
        break;
      case "disconnect_github":
        await mutateAs(ctx, user, github.disconnect, { appId });
        break;
      case "remove_playbook":
        if (!(await playbooks.takeOffShelf(ctx, app))) note = "This app has no playbook.";
        break;
      case "set_cover_page":
        await apps.setCoverPage(ctx, app, op.path);
        break;
      case "set_builder_model":
        await mutateAs(ctx, user, setChoice, {
          appId,
          ...(op.model ? { model: op.model } : {}),
          ...(op.thinkingLevel ? { thinkingLevel: op.thinkingLevel } : {}),
        });
        break;
      case "delete":
        await mutateAs(ctx, user, apps.remove, { appId });
        return { appId, name: app.name, note: "Deleted.", now: null };
    }
    const after = await ctx.db.get(appId);
    return { appId, name: after?.name ?? app.name, note, now: after ? await appOverview(ctx, after) : null };
  },
});

export const managed = internalQuery({
  args: { ...caller, app: v.string() },
  handler: async (ctx, { secret, mateId, app: wanted }) => {
    const { app, user } = await appFor(ctx, secret, mateId, wanted);
    return { appId: app._id, name: app.name, userId: user._id };
  },
});

/** Saves the app as a playbook, or brings its playbook up to date. */
export const savePlaybook = action({
  args: {
    ...caller,
    app: v.string(),
    title: v.string(),
    about: v.string(),
    visibility: v.union(v.literal("organization"), v.literal("public")),
  },
  handler: async (ctx: ActionCtx, { secret, mateId, app, ...playbook }): Promise<{ appId: Id<"microApps">; name: string }> => {
    const { userId, ...found }: { appId: Id<"microApps">; name: string; userId: Id<"users"> } = await ctx.runQuery(
      internal.microApps.forMates.managed,
      { secret, mateId, app },
    );
    await playbooks.saveAsPlaybook(ctx, { appId: found.appId, ...playbook, asUser: userId });
    return found;
  },
});

// ---------------------------------------------------------------------------
// From the builder's host

export const turnEnded = mutation({
  args: {
    secret: v.string(),
    sessionId: v.id("microAppSessions"),
    submissionId: v.string(),
    continuesAs: v.optional(v.string()),
    outcome: v.union(v.literal("completed"), v.literal("failed"), v.literal("aborted")),
    said: v.string(),
  },
  handler: async (ctx, { secret, sessionId, ...end }) => {
    requireServerSecret(secret);
    await builderTurnEnded(ctx, sessionId, end);
    return null;
  },
});

export const asked = mutation({
  args: {
    secret: v.string(),
    sessionId: v.id("microAppSessions"),
    callId: v.string(),
    questions: v.array(
      v.object({ question: v.string(), options: v.array(v.object({ label: v.string(), hint: v.optional(v.string()) })) }),
    ),
  },
  handler: async (ctx, { secret, sessionId, callId, questions }) => {
    requireServerSecret(secret);
    await builderAsked(ctx, sessionId, questions, callId);
    return null;
  },
});

// ---------------------------------------------------------------------------
// The app's card in the mate's chat

/** For the signed-in owner: the app as its card shows it, live. Null once it is gone or not theirs. */
export const card = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    let found;
    try {
      found = await appManagerOrGone(ctx, appId);
    } catch {
      return null;
    }
    if (!found) return null;
    const { app } = found;
    const overview = await appOverview(ctx, app);
    return {
      ...overview,
      coverUrl: overview.built ? (app.cover?.url ?? null) : null,
      missingKeys: (await keysOf(ctx, app)).filter(lacks),
    };
  },
});
