import { test, expect } from "bun:test";
import { createHmac } from "node:crypto";
import { verifySlackSignature } from "../apps/agents/flue/src/channels/slack-signature.ts";
import { PLUGINS, pluginById, pluginKinds, pluginStatus } from "../apps/web/convex/lib/matePlugins.ts";
import { unconfiguredOauthApps } from "../apps/web/convex/lib/oauthApps.ts";
import { slackTokens } from "../apps/web/convex/lib/slackApi.ts";
import { completeOAuth, recordRefresh, resolveForAgent, setMate, tokenForAgent } from "../apps/web/convex/mates/pluginConnections.ts";
import { sendMessage, stream, readMessages, uploadImage } from "../apps/web/convex/mates/slack.ts";
import { encryptSecret, decryptSecret } from "../apps/web/convex/lib/keycrypto.ts";

// Slack as a direct plugin: driven by the catalog,
// one row in matePluginConnections, the shared token path with Slack's
// own adapter. Handlers run against an in-memory db, fetch stubbed.

const TOKEN_URL = "https://slack.com/api/oauth.v2.access";
const ORG = "organizations:team";
const OWNER = "users:owner";

function withEnv(env, run) {
  const keys = ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "AI_KEY_ENC_SECRET", "FLUE_AGENT_SECRET"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { SLACK_CLIENT_ID: "slack-app", SLACK_CLIENT_SECRET: "shh", AI_KEY_ENC_SECRET: "test-key", FLUE_AGENT_SECRET: "glue" }, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  return Promise.resolve(run()).finally(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

/** Routes fetch by Slack method; `calls` records what each was sent. */
function stubSlack(answers) {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const method = String(url).replace("https://slack.com/api/", "");
    // Form-encoded as Slack has always taken, JSON for the streaming chunks.
    const form = init.body instanceof URLSearchParams
      ? Object.fromEntries(init.body)
      : typeof init.body === "string" ? JSON.parse(init.body) : { bytes: init.body.length };
    calls.push({ method, form, authorization: init.headers?.Authorization });
    const answer = answers[method];
    if (!answer) throw new Error(`unexpected Slack call ${method}`);
    return Response.json(typeof answer === "function" ? answer(form, calls) : answer);
  };
  return { calls, restore: () => { globalThis.fetch = realFetch; } };
}

class Db {
  constructor(rows) { this.rows = rows; }
  async get(id) { return Object.values(this.rows).flat().find((row) => row._id === id) ?? null; }
  async insert(table, row) { const id = `${table}:new`; this.rows[table].push({ _id: id, ...row }); return id; }
  async patch(id, patch) { Object.assign(await this.get(id), patch); }
  async replace(id, row) { const old = await this.get(id); for (const k of Object.keys(old)) if (k !== "_id") delete old[k]; Object.assign(old, row); }
  async delete(id) { for (const rows of Object.values(this.rows)) { const i = rows.findIndex((r) => r._id === id); if (i >= 0) rows.splice(i, 1); } }
  query(table) {
    const filters = [];
    const at = (row, path) => path.split(".").reduce((o, k) => o?.[k], row);
    const result = () => (this.rows[table] ?? []).filter((row) => filters.every(([field, value]) => at(row, field) === value));
    const terminal = { first: async () => result()[0] ?? null, unique: async () => result()[0] ?? null, collect: async () => result() };
    return { ...terminal, withIndex: (_name, build) => { const q = { eq: (f, v) => (filters.push([f, v]), q) }; build(q); return terminal; } };
  }
}

async function connectionRow(overrides = {}) {
  return {
    _id: "matePluginConnections:slack", organizationId: ORG, ownerId: OWNER, pluginId: "slack",
    resource: "https://slack.com/api", authorizationServer: "https://slack.com", tokenEndpoint: TOKEN_URL, clientId: "slack-app",
    encryptedAccessToken: await encryptSecret("xoxb-old"), encryptedRefreshToken: await encryptSecret("xoxe-old"),
    expiresAt: Date.now() + 60 * 60_000, connectedAt: 1, account: { teamId: "T1", userId: "U1" }, ...overrides,
  };
}

function db(extra = {}) {
  return new Db({
    // On a paid plan, so the wallet can spend (billing/credits.ts walletStanding).
    organizations: [{ _id: ORG, plan: "team", subscriptionStatus: "active" }],
    memberships: [{ _id: "memberships:owner", orgId: ORG, userId: OWNER, status: "active" }],
    mates: [{ _id: "mates:jack", organizationId: ORG, ownerId: OWNER, name: "Jack" }],
    matePlugins: [{ _id: "matePlugins:slack", organizationId: ORG, ownerId: OWNER, pluginId: "slack", status: "added" }],
    matePluginConnections: [],
    ...extra,
  });
}

/** An action context whose queries and mutations run the real handlers on `database`. */
function actionCtx(database, handlers) {
  const ctx = {
    db: database,
    runQuery: async (ref, args) => handlers.query(ref, args, ctx),
    runMutation: async (ref, args) => handlers.mutation(ref, args, ctx),
    runAction: async (ref, args) => handlers.action(ref, args, ctx),
  };
  return ctx;
}

test("Slack is catalog-driven: a direct app with no MCP server", () => {
  const slack = pluginById("slack");
  expect(slack.signIn).toBe("app");
  expect(slack.mcp).toBeUndefined();
  expect(slack.oauthApp.direct).toBeDefined();
  expect(pluginKinds(slack)).toEqual(["chat", "tools"]);
  expect(unconfiguredOauthApps({})).toContain("slack");
  expect(unconfiguredOauthApps({ SLACK_CLIENT_ID: "id", SLACK_CLIENT_SECRET: "secret", GITHUB_MATE_CLIENT_ID: "id", GITHUB_MATE_CLIENT_SECRET: "secret", GOOGLE_MATE_CLIENT_ID: "id", GOOGLE_MATE_CLIENT_SECRET: "secret" })).toEqual([]);
  expect(pluginStatus(slack, new Set(["slack"]))).toBe("soon");
  expect(pluginStatus(slack, new Set())).toBe("needs_auth");
  // The catalog cannot promise a sign-in it has no wiring for.
  for (const plugin of PLUGINS) {
    if (plugin.signIn === "mcp") expect(plugin.mcp, plugin.id).toBeDefined();
    if (plugin.signIn === "app") expect(plugin.oauthApp?.direct && plugin.oauthApp.resource, plugin.id).toBeTruthy();
  }
});

test("the authorize URL carries the bot scopes and the state, and nothing for a user token", () => {
  const { oauthApp } = pluginById("slack");
  const url = new URL(oauthApp.direct.authorizeUrl({ clientId: "slack-app", redirectUri: "https://casuro.test/cb", state: "st", scopes: oauthApp.scopes }));
  expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
  expect(url.searchParams.get("state")).toBe("st");
  expect(url.searchParams.get("scope")).toBe("app_mentions:read,im:history,im:write,channels:history,groups:history,chat:write,reactions:write,assistant:write,files:write");
  expect(url.searchParams.has("user_scope")).toBe(false);
});

test("only signed Slack requests pass", () => {
  const timestamp = "1700000000";
  const body = '{"type":"url_verification"}';
  const signature = `v0=${createHmac("sha256", "secret").update(`v0:${timestamp}:${body}`).digest("hex")}`;
  const now = Number(timestamp) * 1000;
  expect(verifySlackSignature("secret", timestamp, signature, body, now)).toBe(true);
  expect(verifySlackSignature("secret", timestamp, signature, body + " ", now)).toBe(false);
  expect(verifySlackSignature("secret", timestamp, signature, body, now + 6 * 60_000)).toBe(false);
  expect(verifySlackSignature("", timestamp, signature, body, now)).toBe(false);
});

test("a Slack token response is read into the common shape, identity included", () => {
  const tokens = slackTokens({ ok: true, access_token: "xoxb", refresh_token: "xoxe", expires_in: 3600, scope: "chat:write", team: { id: "T1" }, authed_user: { id: "U1" } }, 1000);
  expect(tokens).toEqual({ accessToken: "xoxb", refreshToken: "xoxe", expiresAt: 3_601_000, scope: "chat:write", account: { teamId: "T1", userId: "U1" } });
  // No rotation: a token that never expires and no refresh token.
  expect(slackTokens({ ok: true, access_token: "xoxb", team: { id: "T1" }, authed_user: { id: "U1" } }, 0).expiresAt).toBeUndefined();
});

test("completing a Slack sign-in stores the bot token with who signed in, through the shared action", async () => {
  await withEnv({}, async () => {
    const database = db();
    const slack = stubSlack({
      "oauth.v2.access": { ok: true, access_token: "xoxb-new", refresh_token: "xoxe-new", expires_in: 43_200, scope: "app_mentions:read,im:history,im:write,channels:history,groups:history,chat:write,reactions:write,assistant:write,files:write", team: { id: "T1" }, authed_user: { id: "U1" } },
    });
    try {
      const stored = [];
      const ctx = { runQuery: async () => OWNER, runMutation: async (_ref, args) => { stored.push(args); } };
      const signIn = {
        organizationId: ORG, pluginId: "slack", code: "code", codeVerifier: "", redirectUri: "https://casuro.test/api/mates/plugins/slack/callback",
        clientId: "slack-app", resource: "https://slack.com/api", authorizationServer: "https://slack.com", tokenEndpoint: TOKEN_URL,
      };
      // The endpoints a callback hands over must be the catalog's.
      await expect(completeOAuth._handler(ctx, { ...signIn, tokenEndpoint: "https://attacker.example/token" })).rejects.toThrow(/does not match its app/);
      await expect(completeOAuth._handler(ctx, { ...signIn, clientId: "someone-else" })).rejects.toThrow(/does not match its app/);
      expect(slack.calls).toHaveLength(0);

      await completeOAuth._handler(ctx, signIn);
      expect(slack.calls[0].form).toEqual({ code: "code", redirect_uri: signIn.redirectUri });
      expect(slack.calls[0].authorization).toBe(`Basic ${btoa("slack-app:shh")}`);
      expect(stored[0].account).toEqual({ teamId: "T1", userId: "U1" });
      expect(await decryptSecret(stored[0].encryptedAccessToken)).toBe("xoxb-new");
    } finally {
      slack.restore();
    }
  });
});

test("an inbound Slack message resolves to the mate by team and user, for an active member with the plugin on", async () => {
  await withEnv({}, async () => {
    const database = db({ matePluginConnections: [await connectionRow()] });
    const ctx = { db: database };
    const from = (userId, dmChannelId) => resolveForAgent._handler(ctx, { secret: "glue", pluginId: "slack", teamId: "T1", userId, dmChannelId });

    // One mate needs no choosing, and a DM's channel is learned on first sight.
    expect(await from("U1", "D1")).toEqual({ mateId: "mates:jack", mateName: "Jack" });
    expect(database.rows.matePluginConnections[0].dmChannelId).toBe("D1");
    expect(await from("U2")).toEqual({ reason: "not_connected" });
    expect(await resolveForAgent._handler(ctx, { secret: "glue", pluginId: "slack", teamId: "T2", userId: "U1" })).toEqual({ reason: "not_connected" });
    await expect(resolveForAgent._handler(ctx, { secret: "wrong", pluginId: "slack", teamId: "T1", userId: "U1" })).rejects.toThrow();

    // A second mate makes the choice the owner's; made on the plugin card.
    database.rows.mates.push({ _id: "mates:jill", organizationId: ORG, ownerId: OWNER, name: "Jill" });
    expect(await from("U1")).toEqual({ reason: "choose_mate" });
    await database.patch("matePluginConnections:slack", { mateId: "mates:jill" });
    expect(await from("U1")).toEqual({ mateId: "mates:jill", mateName: "Jill" });

    // The plugin sent back to needs_auth, then the owner removed from the org.
    database.rows.matePlugins[0].status = "needs_auth";
    expect(await from("U1")).toEqual({ reason: "needs_auth" });
    database.rows.memberships[0].status = "inactive";
    expect(await from("U1")).toEqual({ reason: "not_connected" });
  });
});

test("the owner picks the mate that answers in Slack, and only among their own", async () => {
  await withEnv({}, async () => {
    const database = db({
      users: [{ _id: OWNER, clerkId: "clerk-owner" }],
      matePluginConnections: [await connectionRow()],
    });
    database.rows.mates.push({ _id: "mates:other", organizationId: ORG, ownerId: "users:other", name: "Not mine" });
    const ctx = { db: database, auth: { getUserIdentity: async () => ({ subject: "clerk-owner" }) } };
    await setMate._handler(ctx, { organizationId: ORG, pluginId: "slack", mateId: "mates:jack" });
    expect(database.rows.matePluginConnections[0].mateId).toBe("mates:jack");
    await expect(setMate._handler(ctx, { organizationId: ORG, pluginId: "slack", mateId: "mates:other" })).rejects.toThrow(/Not authorized/);
  });
});

/** The shared token path over the real handlers: the agent's query and mutation refs run against `database`. */
function tokenHandlers(database) {
  return {
    query: async (_ref, { mateId, pluginId }) => {
      const mate = await database.get(mateId);
      const membership = database.rows.memberships.find((m) => m.userId === mate.ownerId);
      if (membership?.status !== "active") return null;
      return database.rows.matePluginConnections.find((c) => c.pluginId === pluginId) ?? null;
    },
    mutation: async (_ref, args) => {
      const { connectionId, ...rest } = args;
      if ("dmChannelId" in rest && Object.keys(rest).length === 1) return database.patch(connectionId, rest);
      return recordRefresh._handler({ db: database }, args);
    },
    action: async (_ref, args, ctx) => tokenForAgent._handler(ctx, args),
  };
}

test("a Slack refresh goes through the shared tokenForAgent with Slack's own form, and rotates the refresh token", async () => {
  await withEnv({}, async () => {
    const database = db({ matePluginConnections: [await connectionRow({ expiresAt: Date.now() + 30_000 })] });
    const ctx = actionCtx(database, tokenHandlers(database));
    const slack = stubSlack({ "oauth.v2.access": { ok: true, access_token: "xoxb-new", refresh_token: "xoxe-new", expires_in: 43_200, team: { id: "T1" } } });
    try {
      expect(await tokenForAgent._handler(ctx, { mateId: "mates:jack", pluginId: "slack", secret: "glue" })).toBe("xoxb-new");
      expect(slack.calls).toHaveLength(1);
      expect(slack.calls[0].form).toEqual({ grant_type: "refresh_token", refresh_token: "xoxe-old" });
      expect(slack.calls[0].authorization).toBe(`Basic ${btoa("slack-app:shh")}`);
      const row = database.rows.matePluginConnections[0];
      expect(await decryptSecret(row.encryptedRefreshToken)).toBe("xoxe-new");
      expect(row.refreshedAt).toBeDefined();
      // Fresh now: no second call.
      expect(await tokenForAgent._handler(ctx, { mateId: "mates:jack", pluginId: "slack", secret: "glue" })).toBe("xoxb-new");
      expect(slack.calls).toHaveLength(1);
    } finally {
      slack.restore();
    }
  });
});

test("a removed member's Slack token is refused by the shared path", async () => {
  await withEnv({}, async () => {
    const database = db({ matePluginConnections: [await connectionRow()] });
    database.rows.memberships[0].status = "inactive";
    const ctx = actionCtx(database, tokenHandlers(database));
    await expect(tokenForAgent._handler(ctx, { mateId: "mates:jack", pluginId: "slack", secret: "glue" })).rejects.toThrow(/not connected/);
  });
});

test("a streamed reply opens, grows and closes one Slack message, as chunks addressed to the owner", async () => {
  await withEnv({}, async () => {
    const database = db({ matePluginConnections: [await connectionRow()] });
    const ctx = actionCtx(database, tokenHandlers(database));
    const slack = stubSlack({
      "chat.startStream": (form) => (form.thread_ts ? { ok: true, ts: "9.1" } : { ok: false, error: "invalid_thread_ts" }),
      "chat.appendStream": { ok: true },
      "chat.stopStream": { ok: true },
      "conversations.history": { ok: true, messages: [{ user: "U1", text: "later", ts: "2.0" }, { bot_id: "B1", text: "earlier", ts: "1.0" }] },
    });
    try {
      const args = { mateId: "mates:jack", secret: "glue", channel: "D1" };
      const step = { type: "task_update", id: "t1", title: "Thinking", status: "in_progress" };
      // Slack's refusal reaches the caller as its code, so the relay can answer it with a thread.
      await expect(stream._handler(ctx, { ...args, op: "start", chunks: [step] })).rejects.toMatchObject({ data: "invalid_thread_ts" });
      expect(await stream._handler(ctx, { ...args, op: "start", threadTs: "1.0", chunks: [step] })).toEqual({ ts: "9.1" });
      expect(await stream._handler(ctx, { ...args, op: "append", ts: "9.1", chunks: [{ type: "markdown_text", text: "Hello" }] })).toEqual({ ts: "9.1" });
      expect(await stream._handler(ctx, { ...args, op: "stop", ts: "9.1" })).toEqual({ ts: "9.1" });
      expect(slack.calls.map((c) => [c.method, c.form])).toEqual([
        ["chat.startStream", { channel: "D1", recipient_team_id: "T1", recipient_user_id: "U1", task_display_mode: "timeline", chunks: [step] }],
        ["chat.startStream", { channel: "D1", recipient_team_id: "T1", recipient_user_id: "U1", task_display_mode: "timeline", thread_ts: "1.0", chunks: [step] }],
        ["chat.appendStream", { channel: "D1", ts: "9.1", chunks: [{ type: "markdown_text", text: "Hello" }] }],
        ["chat.stopStream", { channel: "D1", ts: "9.1" }],
      ]);
      await expect(stream._handler(ctx, { ...args, op: "append", chunks: [] })).rejects.toThrow(/needs its ts/);
      // Recent messages come back trimmed and oldest first.
      expect(await readMessages._handler(ctx, { ...args, limit: 2 })).toEqual([
        { user: "B1", text: "earlier", ts: "1.0" },
        { user: "U1", text: "later", ts: "2.0" },
      ]);
      expect(slack.calls.at(-1).form).toEqual({ channel: "D1", limit: "2" });
    } finally {
      slack.restore();
    }
  });
});

test("a screenshot goes up in Slack's three steps, into the conversation it was asked from", async () => {
  await withEnv({}, async () => {
    const database = db({ matePluginConnections: [await connectionRow()] });
    const ctx = actionCtx(database, tokenHandlers(database));
    const slack = stubSlack({
      "files.getUploadURLExternal": { ok: true, upload_url: "https://slack.com/api/upload-here", file_id: "F1" },
      "upload-here": { ok: true },
      "files.completeUploadExternal": { ok: true },
    });
    try {
      const base64 = Buffer.from("not really a jpeg").toString("base64");
      const sent = await uploadImage._handler(ctx, { mateId: "mates:jack", secret: "glue", base64, filename: "screen.jpg", channel: "C1", threadTs: "1.5", comment: "the page" });
      expect(sent).toEqual({ channel: "C1", fileId: "F1" });
      expect(slack.calls.map((c) => [c.method, c.form])).toEqual([
        ["files.getUploadURLExternal", { filename: "screen.jpg", length: "17" }],
        ["upload-here", { bytes: 17 }],
        ["files.completeUploadExternal", { files: [{ id: "F1", title: "screen.jpg" }], channel_id: "C1", thread_ts: "1.5", initial_comment: "the page" }],
      ]);
    } finally {
      slack.restore();
    }
  });
});

test("token_expired from Slack forces one refresh and the call is made again", async () => {
  await withEnv({}, async () => {
    const database = db({ matePluginConnections: [await connectionRow()] });
    const ctx = actionCtx(database, tokenHandlers(database));
    const slack = stubSlack({
      "chat.postMessage": (form, calls) => (calls.some((c) => c.method === "oauth.v2.access") ? { ok: true, ts: "1.2" } : { ok: false, error: "token_expired" }),
      "oauth.v2.access": { ok: true, access_token: "xoxb-new", refresh_token: "xoxe-new", expires_in: 43_200, team: { id: "T1" } },
    });
    try {
      const sent = await sendMessage._handler(ctx, { mateId: "mates:jack", secret: "glue", channel: "C1", text: "hi", threadTs: "1.0" });
      expect(sent).toEqual({ channel: "C1", ts: "1.2" });
      expect(slack.calls.map((c) => c.method)).toEqual(["chat.postMessage", "oauth.v2.access", "chat.postMessage"]);
      expect(slack.calls[2].authorization).toBe("Bearer xoxb-new");
      expect(slack.calls[2].form).toEqual({ channel: "C1", text: "hi", thread_ts: "1.0" });
      expect(database.rows.matePlugins[0].status).toBe("added");
    } finally {
      slack.restore();
    }
  });
});

test("a refresh refused as revoked marks the plugin needs_auth; a lost race does not", async () => {
  await withEnv({}, async () => {
    const database = db({ matePluginConnections: [await connectionRow()] });
    const ctx = actionCtx(database, tokenHandlers(database));
    const slack = stubSlack({ "oauth.v2.access": { ok: false, error: "invalid_refresh_token" } });
    try {
      await expect(tokenForAgent._handler(ctx, { mateId: "mates:jack", pluginId: "slack", secret: "glue", refresh: true })).rejects.toThrow(/invalid_refresh_token/);
      expect(database.rows.matePlugins[0].status).toBe("needs_auth");
      expect(database.rows.matePluginConnections[0].lastError).toMatch(/invalid_refresh_token/);
    } finally {
      slack.restore();
    }

    // The row was rotated by a concurrent refresh after this one read it:
    // the failure is recorded, the fresh grant is left alone.
    database.rows.matePlugins[0].status = "added";
    await recordRefresh._handler({ db: database }, { connectionId: "matePluginConnections:slack", lastError: "invalid_grant", needsAuth: true, usedRefreshToken: "stale-ciphertext" });
    expect(database.rows.matePlugins[0].status).toBe("added");
    // A hiccup is never a reason to ask for a sign-in.
    await recordRefresh._handler({ db: database }, { connectionId: "matePluginConnections:slack", lastError: "fetch failed", needsAuth: false });
    expect(database.rows.matePlugins[0].status).toBe("added");
  });
});

test("the one send tool defaults to the owner's DM, opened once and remembered", async () => {
  await withEnv({}, async () => {
    const database = db({ matePluginConnections: [await connectionRow()] });
    const ctx = actionCtx(database, tokenHandlers(database));
    const slack = stubSlack({
      "conversations.open": { ok: true, channel: { id: "D9" } },
      "chat.postMessage": { ok: true, ts: "3.4" },
    });
    try {
      expect(await sendMessage._handler(ctx, { mateId: "mates:jack", secret: "glue", text: "done" })).toEqual({ channel: "D9", ts: "3.4" });
      expect(slack.calls.map((c) => c.method)).toEqual(["conversations.open", "chat.postMessage"]);
      expect(slack.calls[0].form).toEqual({ users: "U1" });
      expect(database.rows.matePluginConnections[0].dmChannelId).toBe("D9");
      await sendMessage._handler(ctx, { mateId: "mates:jack", secret: "glue", text: "again" });
      expect(slack.calls.filter((c) => c.method === "conversations.open")).toHaveLength(1);
      await expect(sendMessage._handler(ctx, { mateId: "mates:jack", secret: "glue", text: "  " })).rejects.toThrow(/Nothing to send/);
      await expect(sendMessage._handler(ctx, { mateId: "mates:jack", secret: "nope", text: "x" })).rejects.toThrow();
    } finally {
      slack.restore();
    }
  });
});

// --- The flue channel: signed ingress, dispatch, and the relay guard ---

import { spyOn } from "bun:test";
import { assistantText, relayOnce } from "../apps/agents/flue/src/channels/relay.ts";

test("one completed turn relays once, and a failed relay gives the turn back", async () => {
  const sent = [];
  const turn = { submissionId: "s1", turnId: "t1" };
  relayOnce(turn, async () => { sent.push("first"); }, () => {});
  relayOnce(turn, async () => { sent.push("again"); }, () => {});
  await Bun.sleep(0);
  expect(sent).toEqual(["first"]);
  const errors = [];
  relayOnce({ submissionId: "s2", turnId: "t2" }, async () => { throw new Error("slack down"); }, (e) => errors.push(e.message));
  await Bun.sleep(0);
  expect(errors).toEqual(["slack down"]);
  relayOnce({ submissionId: "s2", turnId: "t2" }, async () => { sent.push("retried"); }, () => {});
  await Bun.sleep(0);
  expect(sent).toEqual(["first", "retried"]);
  expect(assistantText({ role: "assistant", parts: [{ type: "reasoning", text: "hm" }, { type: "text", text: "Done." }] })).toBe("Done.");
  expect(assistantText({ role: "user", content: "hi" })).toBe("");
});

async function slackRequest(channel, envelope, { secret = "signing", skew = 0 } = {}) {
  const body = JSON.stringify(envelope);
  const timestamp = String(Math.floor(Date.now() / 1000) + skew);
  const signature = `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
  return channel.request("/webhook", {
    method: "POST", body,
    headers: { "content-type": "application/json", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature },
  });
}

test("the Slack webhook takes only signed events, answers the challenge, and dispatches one turn per event id", async () => {
  // The same module instance the channel imports, reached by path since tests/ has no resolution for it.
  const runtime = await import("../apps/agents/flue/node_modules/@flue/runtime/dist/index.mjs");
  const glue = await import("../apps/agents/flue/src/glue.ts");
  const { channel } = await import("../apps/agents/flue/src/channels/slack.ts");
  const saved = process.env.SLACK_SIGNING_SECRET;
  process.env.SLACK_SIGNING_SECRET = "signing";
  const calls = { mutation: [], action: [] };
  const convexClient = spyOn(glue, "convexClient").mockReturnValue({
    mutation: async (_ref, args) => { calls.mutation.push(args); return args.userId === "U1" ? { mateId: "mates:jack", mateName: "Jack" } : { reason: "not_connected" }; },
    action: async (_ref, args) => { calls.action.push(args); },
  });
  const glueSecret = spyOn(glue, "glueSecret").mockReturnValue("glue");
  const dispatched = [];
  const dispatch = spyOn(runtime, "dispatch").mockImplementation(async (_agent, request) => { dispatched.push(request); return {}; });
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const envelope = (event) => ({ type: "event_callback", team_id: "T1", event_id: "Ev1", event });
    const dm = { type: "message", channel_type: "im", channel: "D1", user: "U1", text: "hello", ts: "1.0" };

    expect((await slackRequest(channel, { type: "url_verification", challenge: "c" }, { secret: "wrong" })).status).toBe(401);
    expect((await slackRequest(channel, { type: "url_verification", challenge: "c" }, { skew: 600 })).status).toBe(401);
    const challenge = await slackRequest(channel, { type: "url_verification", challenge: "c" });
    expect(challenge.status).toBe(200);
    expect(await challenge.text()).toBe("c");

    // The app's own posts, edits and a mention of nothing are not turns.
    expect((await slackRequest(channel, envelope({ ...dm, bot_id: "B1" }))).status).toBe(200);
    expect((await slackRequest(channel, envelope({ ...dm, subtype: "message_changed" }))).status).toBe(200);
    expect((await slackRequest(channel, envelope({ ...dm, type: "app_mention", channel_type: "channel", text: "<@UBOT>" }))).status).toBe(200);
    expect(dispatched).toHaveLength(0);
    expect(calls.mutation).toHaveLength(0);

    // A DM: resolved by team and user, the DM channel learned, one turn.
    expect((await slackRequest(channel, envelope(dm))).status).toBe(200);
    expect(calls.mutation[0]).toEqual({ secret: "glue", pluginId: "slack", teamId: "T1", userId: "U1", dmChannelId: "D1" });
    expect(dispatched[0]).toEqual({
      id: "mates:jack", idempotencyKey: "slack:Ev1",
      // The words, then where they came from, so the mate can read the thread back.
      message: { kind: "user", body: "hello\n\n(from your Slack DM, channel D1)" },
    });

    // A mention in a channel: the mention stripped, the reply bound to the thread.
    const mention = { type: "app_mention", channel: "C1", user: "U1", text: "<@UBOT> status?", ts: "2.0", thread_ts: "1.5" };
    await slackRequest(channel, { ...envelope(mention), event_id: "Ev2" });
    expect(dispatched[1].message.body).toBe("status?\n\n(from Slack channel C1, thread 1.5)");
    expect(calls.mutation[1].dmChannelId).toBeUndefined();
    // Each accepted message gets the app's eyes while the mate works on it.
    expect(calls.action.map((a) => ({ channel: a.channel, ts: a.ts, name: a.name, on: a.on }))).toEqual([
      { channel: "D1", ts: "1.0", name: "eyes", on: true },
      { channel: "C1", ts: "2.0", name: "eyes", on: true },
    ]);

    // A sender the app cannot serve gets one line back and no turn.
    await slackRequest(channel, { ...envelope({ ...mention, user: "U2" }), event_id: "Ev3" });
    expect(dispatched).toHaveLength(2);
    expect(calls.action.at(-1)).toMatchObject({ teamId: "T1", channel: "C1", threadTs: "1.5", text: expect.stringMatching(/not connected to Mates/) });
    expect(calls.action).toHaveLength(3);
  } finally {
    convexClient.mockRestore(); glueSecret.mockRestore(); dispatch.mockRestore(); log.mockRestore();
    if (saved === undefined) delete process.env.SLACK_SIGNING_SECRET;
    else process.env.SLACK_SIGNING_SECRET = saved;
  }
});
