import { ConvexError, v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { appGithubRecord } from "../lib/appGithub";
import { requireServerSecret } from "../lib/serverSecret";
import { memberAccessToken } from "../mates/pluginConnections";
import { flueTarget } from "../mates/routines";
import { requireAppManager } from "./access";
import { providersFromEnv } from "./providers";
import { PRODUCT_NAME, PRODUCT_NAMES } from "../lib/product";

// An app's code in its owner's GitHub: a mirror. Casuro's repository stays the source of truth; GitHub gets
// every commit and release tag after it is made. The repository is created
// with the person's own GitHub sign-in (the mates' `github` plugin
// connection, the same one), and pushed by Flue with an installation token
// for that one repository, which only pushTicket hands out. Nothing here
// ever changes or deletes anything on GitHub but by pushing.

export type GithubRepoState = "queued" | "pushing" | "pushed" | "failed" | "stopped";

export type GithubForApp = {
  configured: boolean;
  signedIn: boolean;
  repo: null | {
    fullName: string;
    htmlUrl: string;
    state: GithubRepoState;
    lastPushedCommit?: string;
    lastPushedAt?: number;
    lastError?: string;
    stoppedReason?: "diverged";
  };
};

export type GithubAccount = { installationId: number; login: string; type: "User" | "Organization"; avatarUrl: string };

export type GithubPushTicket =
  | {
      bundleUrl: string;
      remoteUrl: string;
      token: string;
      branch: string;
      tags: { name: string; commit: string; message: string }[];
    }
  | { skip: string };

type GithubRecord = NonNullable<Doc<"microApps">["github"]>;

const GITHUB_ENV = [
  "GITHUB_MATE_CLIENT_ID",
  "GITHUB_MATE_CLIENT_SECRET",
  "GITHUB_MATE_APP_ID",
  "GITHUB_MATE_APP_PRIVATE_KEY",
  "GITHUB_MATE_APP_SLUG",
];

/** How many names connect tries, `slug`, `slug-2` ... before giving up. */
const MAX_NAME_TRIES = 10;
const MAX_ERROR = 500;

function configured(): boolean {
  return GITHUB_ENV.every((name) => !!process.env[name]?.trim());
}

function fail(code: "not_signed_in" | "not_installed" | "already_connected" | "cannot_create", message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code, message });
}

async function githubApi<T>(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`https://api.github.com${path}`, {
    method: init.method ?? "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as T };
}

// --- A push wanted ---

/**
 * Asks for a push of the app's repository: after connect, after the
 * builder records a commit, after a release goes live, on retry. Nothing
 * while there is no copy or it has stopped. Flue runs one push at a time
 * per app, so a burst of these costs one push after the current one.
 */
export async function queuePush(ctx: MutationCtx, appId: Id<"microApps">): Promise<void> {
  const app = await ctx.db.get(appId);
  if (!app?.github || app.github.state === "stopped") return;
  await ctx.db.patch(appId, { github: { ...app.github, state: "queued" } });
  await ctx.scheduler.runAfter(0, internal.microApps.github.startPush, { appId });
}

/** Asks Flue to push, as releases.ts startJob asks it to release; Flue answers at once. */
export const startPush = internalAction({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<null> => {
    const target = flueTarget();
    let error: string | null = null;
    if (!target) error = "The push service is not configured (FLUE_MATE_URL / FLUE_EVAL_URL)";
    else {
      try {
        const response = await fetch(`${target.url}/jobs/micro-app-github-push`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) },
          body: JSON.stringify({ appId }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status} ${(await response.text().catch(() => "")).slice(0, 200)}`);
      } catch (cause) {
        error = `The push did not start: ${cause instanceof Error ? cause.message : String(cause)}`;
      }
    }
    if (error) await ctx.runMutation(internal.microApps.github.markFailed, { appId, error });
    return null;
  },
});

export const markFailed = internalMutation({
  args: { appId: v.id("microApps"), error: v.string() },
  handler: async (ctx, { appId, error }) => {
    const app = await ctx.db.get(appId);
    if (!app?.github || app.github.state === "stopped") return;
    await ctx.db.patch(appId, { github: { ...app.github, state: "failed", lastError: error.slice(0, MAX_ERROR) } });
  },
});

// --- For the web app ---

export const forApp = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<GithubForApp | null> => {
    let manager;
    try {
      manager = await requireAppManager(ctx, appId);
    } catch {
      return null;
    }
    const { app, user } = manager;
    const connection = await ctx.db
      .query("matePluginConnections")
      .withIndex("by_owner_plugin", (q) => q.eq("organizationId", app.organizationId).eq("ownerId", user._id).eq("pluginId", "github"))
      .first();
    const github = app.github;
    return {
      configured: configured(),
      signedIn: !!connection,
      repo: github
        ? {
            fullName: github.fullName,
            htmlUrl: github.htmlUrl,
            state: github.state,
            lastPushedCommit: github.lastPushedCommit,
            lastPushedAt: github.lastPushedAt,
            lastError: github.lastError,
            stoppedReason: github.stoppedReason,
          }
        : null,
    };
  },
});

/** For the actions: the app and the person, when they manage it. */
export const managerOf = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const { app, user } = await requireAppManager(ctx, appId);
    return { app, userId: user._id };
  },
});

async function viewerToken(ctx: ActionCtx, app: Doc<"microApps">, userId: Id<"users">): Promise<string> {
  let token: string | null;
  try {
    token = await memberAccessToken(ctx, app.organizationId, userId, "github");
  } catch {
    token = null;
  }
  if (!token) throw fail("not_signed_in", "Sign in to GitHub first");
  return token;
}

type Installation = {
  id: number;
  account: { login: string; type: string; avatar_url: string } | null;
  repository_selection?: "all" | "selected";
};

async function installationsOf(token: string): Promise<Installation[]> {
  const { status, body } = await githubApi<{ installations?: Installation[]; message?: string }>(token, "/user/installations?per_page=100");
  if (status === 401) throw fail("not_signed_in", "Sign in to GitHub again");
  if (status >= 400) throw new ConvexError(`GitHub did not list your accounts: ${body.message ?? `HTTP ${status}`}`);
  return body.installations ?? [];
}

const accountType = (type: string | undefined): "User" | "Organization" => (type === "Organization" ? "Organization" : "User");

/** The accounts the GitHub App is installed on that the person can reach. */
export const accounts = action({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<{ accounts: GithubAccount[] }> => {
    const { app, userId } = await ctx.runQuery(internal.microApps.github.managerOf, { appId });
    const token = await viewerToken(ctx, app, userId);
    const installations = await installationsOf(token);
    return {
      accounts: installations
        .filter((i) => i.account)
        .map((i) => ({ installationId: i.id, login: i.account!.login, type: accountType(i.account!.type), avatarUrl: i.account!.avatar_url })),
    };
  },
});

type CreatedRepo = { id: number; full_name: string; html_url: string; default_branch?: string; owner?: { login: string } };

/**
 * Creates the private repository on the installation's account, named
 * after the app (`-2`, `-3` when taken), records it and starts the first
 * push. The installation must be one GitHub lists for this person: an id
 * from a browser is never taken on trust.
 */
export const connect = action({
  args: { appId: v.id("microApps"), installationId: v.number() },
  handler: async (ctx, { appId, installationId }): Promise<{ fullName: string; htmlUrl: string }> => {
    const { app, userId } = await ctx.runQuery(internal.microApps.github.managerOf, { appId });
    if (app.github) throw fail("already_connected", `This app's code is already on GitHub at ${app.github.fullName}`);
    const token = await viewerToken(ctx, app, userId);
    const installation = (await installationsOf(token)).find((i) => i.id === installationId);
    if (!installation?.account) throw fail("not_installed", `${PRODUCT_NAMES} GitHub app is not installed on that account`);
    const type = accountType(installation.account.type);
    const login = installation.account.login;
    const path = type === "Organization" ? `/orgs/${encodeURIComponent(login)}/repos` : "/user/repos";

    let created: CreatedRepo | null = null;
    for (let n = 1; n <= MAX_NAME_TRIES && !created; n++) {
      const name = n === 1 ? app.slug : `${app.slug}-${n}`;
      const { status, body } = await githubApi<CreatedRepo & { message?: string; errors?: { message?: string }[] }>(token, path, {
        method: "POST",
        // No README or anything else: the first push brings the whole history.
        body: { name, private: true, auto_init: false, description: `${app.name}, built with ${PRODUCT_NAME}` },
      });
      if (status === 201) created = body;
      else if (status === 422 && (body.errors ?? []).some((e) => /already exists/i.test(e.message ?? ""))) continue;
      else throw fail("cannot_create", `GitHub did not create the repository: ${body.errors?.[0]?.message ?? body.message ?? `HTTP ${status}`}`);
    }
    if (!created) throw fail("cannot_create", `Every name from ${app.slug} to ${app.slug}-${MAX_NAME_TRIES} is taken on ${login}`);
    // An installation on selected repositories does not take in a new one
    // by itself, and its token could not push there without it.
    if (installation.repository_selection === "selected") {
      const { status } = await githubApi(token, `/user/installations/${installationId}/repositories/${created.id}`, { method: "PUT" });
      if (status !== 204) {
        throw fail(
          "cannot_create",
          `GitHub created ${created.full_name} but did not let ${PRODUCT_NAMES} app reach it. Allow the repository in the app's installation settings on GitHub, then connect again.`,
        );
      }
    }

    const github: GithubRecord = {
      installationId,
      accountLogin: created.owner?.login ?? login,
      accountType: type,
      repoId: created.id,
      fullName: created.full_name,
      htmlUrl: created.html_url,
      defaultBranch: created.default_branch || "main",
      connectedBy: userId,
      connectedAt: Date.now(),
      state: "queued",
    };
    await ctx.runMutation(internal.microApps.github.saveConnection, { appId, github });
    return { fullName: created.full_name, htmlUrl: created.html_url };
  },
});

export const saveConnection = internalMutation({
  args: { appId: v.id("microApps"), github: appGithubRecord },
  handler: async (ctx, { appId, github }) => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted") throw new ConvexError("App not found");
    // Two connects at once: the first one's repository is the copy.
    if (app.github) throw fail("already_connected", `This app's code is already on GitHub at ${app.github.fullName}`);
    await ctx.db.patch(appId, { github });
    await queuePush(ctx, appId);
  },
});

/** A failed push, queued again. */
export const retry = mutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<null> => {
    const { app } = await requireAppManager(ctx, appId);
    if (app.github?.state === "failed") await queuePush(ctx, appId);
    return null;
  },
});

/** Stops copying: removes the record, and nothing on GitHub changes. */
export const disconnect = mutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<null> => {
    const { app } = await requireAppManager(ctx, appId);
    if (app.github) await ctx.db.patch(appId, { github: undefined });
    return null;
  },
});

// --- For Flue ---

export const pushState = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<
    { skip: string } | { repoKey: string; github: GithubRecord; tags: { name: string; commit: string; message: string }[] }
  > => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted") return { skip: "the app is gone" };
    if (!app.github) return { skip: "the app is not connected to GitHub" };
    if (app.github.state === "stopped") return { skip: "copying to GitHub has stopped" };
    const releases = await ctx.db
      .query("microAppReleases")
      .withIndex("by_app_number", (q) => q.eq("appId", appId))
      .collect();
    return {
      repoKey: app.repo.key,
      github: app.github,
      // Release tags are made in the release job's own sandbox and never
      // reach the bundle, so they are sent as the release job makes them;
      // only for versions that went live, so a tag on GitHub is one that shipped.
      tags: releases
        .filter((r) => r.status === "live" || r.status === "superseded")
        .map((r) => ({ name: r.tag, commit: r.commit, message: `Release ${r.number}` })),
    };
  },
});

export const markPushing = internalMutation({
  args: { appId: v.id("microApps"), repoId: v.number(), fullName: v.optional(v.string()), htmlUrl: v.optional(v.string()) },
  handler: async (ctx, { appId, repoId, fullName, htmlUrl }): Promise<boolean> => {
    const app = await ctx.db.get(appId);
    // Disconnected, stopped or connected to another repository meanwhile.
    if (!app?.github || app.github.state === "stopped" || app.github.repoId !== repoId) return false;
    await ctx.db.patch(appId, {
      github: { ...app.github, state: "pushing", ...(fullName ? { fullName } : {}), ...(htmlUrl ? { htmlUrl } : {}) },
    });
    return true;
  },
});

/** What Flue needs for one push, with a token for that one repository; marks the copy pushing. */
export const pushTicket = action({
  args: { secret: v.string(), appId: v.id("microApps") },
  handler: async (ctx, { secret, appId }): Promise<GithubPushTicket> => {
    requireServerSecret(secret);
    const state = await ctx.runQuery(internal.microApps.github.pushState, { appId });
    if ("skip" in state) return { skip: state.skip };
    const { github } = state;
    let minted: { token: string; fullName?: string; htmlUrl?: string };
    try {
      minted = await ctx.runAction(internal.microApps.githubToken.installationToken, { installationId: github.installationId, repoId: github.repoId });
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      await ctx.runMutation(internal.microApps.github.markFailed, { appId, error });
      return { skip: error };
    }
    const marked = await ctx.runMutation(internal.microApps.github.markPushing, {
      appId, repoId: github.repoId, fullName: minted.fullName, htmlUrl: minted.htmlUrl,
    });
    if (!marked) return { skip: "the app's GitHub copy changed meanwhile" };
    return {
      bundleUrl: await providersFromEnv().files.presignGet({ key: state.repoKey }),
      remoteUrl: `https://github.com/${minted.fullName ?? github.fullName}.git`,
      token: minted.token,
      branch: github.defaultBranch,
      tags: state.tags,
    };
  },
});

/** How the push went: pushed, refused as not fast-forward (the copy stops), or failed. */
export const recordPush = mutation({
  args: {
    secret: v.string(),
    appId: v.id("microApps"),
    ok: v.boolean(),
    commit: v.optional(v.string()),
    error: v.optional(v.string()),
    diverged: v.optional(v.boolean()),
  },
  handler: async (ctx, { secret, appId, ok, commit, error, diverged }): Promise<null> => {
    requireServerSecret(secret);
    const app = await ctx.db.get(appId);
    if (!app?.github || app.github.state === "stopped") return null;
    const github = app.github;
    if (ok) {
      await ctx.db.patch(appId, {
        github: {
          ...github, state: "pushed", lastError: undefined,
          ...(commit ? { lastPushedCommit: commit } : {}), lastPushedAt: Date.now(),
        },
      });
    } else if (diverged) {
      await ctx.db.patch(appId, { github: { ...github, state: "stopped", stoppedReason: "diverged", lastError: undefined } });
    } else {
      await ctx.db.patch(appId, {
        github: { ...github, state: "failed", lastError: (error?.trim() || "The push to GitHub failed").slice(0, MAX_ERROR) },
      });
    }
    return null;
  },
});

/** The builder's put_code_on_github: where the app's code is on GitHub, if anywhere. */
export const forBuilder = query({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }): Promise<{ repo: null | { fullName: string; htmlUrl: string; state: string } }> => {
    requireServerSecret(secret);
    const session = await ctx.db.get(sessionId);
    const app = session ? await ctx.db.get(session.appId) : null;
    if (!app || app.status === "deleted") throw new ConvexError("App not found");
    const github = app.github;
    return { repo: github ? { fullName: github.fullName, htmlUrl: github.htmlUrl, state: github.state } : null };
  },
});
