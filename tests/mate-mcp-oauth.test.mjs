import { test } from "bun:test";
import assert from "node:assert/strict";

const MCP = "https://mcp.example.com/mcp";
const AS = "https://auth.example.com";

function server(overrides = {}) {
  return {
    resource: MCP, authorizationServer: AS, authorizationEndpoint: `${AS}/oauth/authorize`, tokenEndpoint: `${AS}/oauth/token`,
    registrationEndpoint: `${AS}/oauth/register`, scopes: ["mcp"], ...overrides,
  };
}

test("discovery reads the resource metadata, then the authorization server's", async () => {
  const { discoverMcpOauth } = await import("../apps/web/convex/lib/mcpOauth.ts");
  const seen = [];
  const fetcher = async (url) => {
    seen.push(url);
    if (url === "https://mcp.example.com/.well-known/oauth-protected-resource/mcp") return new Response("", { status: 404 });
    if (url === "https://mcp.example.com/.well-known/oauth-protected-resource") return Response.json({ resource: MCP, authorization_servers: [AS], scopes_supported: ["mcp"] });
    if (url === `${AS}/.well-known/oauth-authorization-server`) return Response.json({ issuer: AS, authorization_endpoint: `${AS}/oauth/authorize`, token_endpoint: `${AS}/oauth/token`, registration_endpoint: `${AS}/oauth/register` });
    throw new Error(`unexpected ${url}`);
  };
  const found = await discoverMcpOauth(MCP, fetcher);
  assert.deepEqual(found, server());
  assert.equal(seen[0], "https://mcp.example.com/.well-known/oauth-protected-resource/mcp", "the path-aware document is tried first");
});

test("discovery forbids redirects on both metadata requests", async () => {
  const { discoverMcpOauth } = await import("../apps/web/convex/lib/mcpOauth.ts");
  const fetcher = async (url, init) => {
    assert.equal(init?.redirect, "error");
    return url.includes("oauth-protected-resource")
      ? Response.json({ authorization_servers: [AS] })
      : Response.json({ authorization_endpoint: `${AS}/authorize`, token_endpoint: `${AS}/token` });
  };
  await discoverMcpOauth(MCP, fetcher);
});

test("discovery rejects OAuth endpoints that would send credentials over HTTP", async () => {
  const { discoverMcpOauth } = await import("../apps/web/convex/lib/mcpOauth.ts");
  const fetcher = async (url) => url.includes("oauth-protected-resource")
    ? Response.json({ resource: MCP, authorization_servers: [AS] })
    : Response.json({
        authorization_endpoint: "http://auth.example.com/authorize",
        token_endpoint: `${AS}/oauth/token`,
        registration_endpoint: `${AS}/oauth/register`,
      });
  await assert.rejects(discoverMcpOauth(MCP, fetcher), /HTTPS/i);
});

test("registration asks for a public code-flow client and returns its id", async () => {
  const { registerMcpClient } = await import("../apps/web/convex/lib/mcpOauth.ts");
  let sent;
  const fetcher = async (_url, init) => { assert.equal(init.redirect, "error"); sent = JSON.parse(init.body); return Response.json({ client_id: "cid-1" }); };
  const id = await registerMcpClient(server(), { clientName: "Mates mates", redirectUri: "https://app.example.com/cb" }, fetcher);
  assert.equal(id, "cid-1");
  assert.deepEqual(sent.redirect_uris, ["https://app.example.com/cb"]);
  assert.equal(sent.token_endpoint_auth_method, "none");
  assert.deepEqual(sent.grant_types, ["authorization_code", "refresh_token"]);
});

test("the authorize URL carries PKCE, state, the resource and the scope", async () => {
  const { authorizeUrl, pkcePair } = await import("../apps/web/convex/lib/mcpOauth.ts");
  const { verifier, challenge } = await pkcePair();
  assert.notEqual(verifier, challenge);
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  const url = new URL(authorizeUrl(server(), { clientId: "cid-1", redirectUri: "https://app.example.com/cb", state: "st", challenge }));
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), challenge);
  assert.equal(url.searchParams.get("resource"), MCP);
  assert.equal(url.searchParams.get("scope"), "mcp");
  assert.equal(url.searchParams.get("state"), "st");
});

test("the code exchange is a public-client PKCE grant bound to the resource", async () => {
  const { exchangeMcpCode } = await import("../apps/web/convex/lib/mcpOauth.ts");
  let form;
  const fetcher = async (_url, init) => { assert.equal(init.redirect, "error"); form = Object.fromEntries(new URLSearchParams(init.body)); return Response.json({ access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "mcp" }); };
  const tokens = await exchangeMcpCode(server(), { clientId: "cid-1", code: "c", verifier: "v", redirectUri: "https://app.example.com/cb" }, fetcher, 1_000);
  assert.deepEqual(form, { grant_type: "authorization_code", code: "c", redirect_uri: "https://app.example.com/cb", client_id: "cid-1", code_verifier: "v", resource: MCP });
  assert.deepEqual(tokens, { accessToken: "at", refreshToken: "rt", expiresAt: 3_601_000, scope: "mcp" });
});

test("refresh keeps the old refresh token when the server does not rotate it", async () => {
  const { refreshMcpTokens, needsRefresh } = await import("../apps/web/convex/lib/mcpOauth.ts");
  const fetcher = async (_url, init) => { assert.equal(init.redirect, "error"); return Response.json({ access_token: "at2", expires_in: 60 }); };
  const tokens = await refreshMcpTokens(server(), { clientId: "cid-1", refreshToken: "rt" }, fetcher, 0);
  assert.deepEqual(tokens, { accessToken: "at2", refreshToken: "rt", expiresAt: 60_000 });
  assert.equal(needsRefresh(tokens, 0), true, "a minute left is inside the two-minute margin");
  assert.equal(needsRefresh({ expiresAt: 10 * 60_000 }, 0), false);
  assert.equal(needsRefresh({}, 0), false, "no expiry known means no refresh");
});

test("GitHub app tokens use a confidential client and do not send an MCP resource", async () => {
  const { authorizeUrl, exchangeMcpCode, refreshMcpTokens } = await import("../apps/web/convex/lib/mcpOauth.ts");
  const seen = [];
  const fetcher = async (_url, init) => {
    seen.push(Object.fromEntries(new URLSearchParams(init.body)));
    return Response.json({ access_token: "ghu_token", refresh_token: "ghr_token", expires_in: 28_800 });
  };
  const github = { tokenEndpoint: "https://github.com/login/oauth/access_token", resource: "https://api.githubcopilot.com/mcp/" };
  const authorization = new URL(authorizeUrl(server({ ...github, scopes: [] }), {
    clientId: "github-app", redirectUri: "https://app.example.com/cb", state: "state", challenge: "challenge", includeResource: false,
  }));
  assert.equal(authorization.searchParams.has("resource"), false);
  assert.equal(authorization.searchParams.has("scope"), false);
  const credentials = { clientId: "github-app", clientSecret: "secret" };
  await exchangeMcpCode(github, { ...credentials, code: "code", verifier: "verifier", redirectUri: "https://app.example.com/cb", includeResource: false }, fetcher);
  await refreshMcpTokens(github, { ...credentials, refreshToken: "old-token", includeResource: false }, fetcher);
  assert.equal(seen[0].client_secret, "secret");
  assert.equal(seen[0].resource, undefined);
  assert.equal(seen[1].client_secret, "secret");
  assert.equal(seen[1].resource, undefined);
});

test("GitHub is offered as a connectable plugin", async () => {
  const { pluginById, pluginStatus } = await import("../apps/web/convex/lib/matePlugins.ts");
  assert.equal(pluginStatus(pluginById("github")), "needs_auth");
});

test("Juicebox uses the shared MCP sign-in and is available to mates", async () => {
  const { pluginById, pluginStatus } = await import("../apps/web/convex/lib/matePlugins.ts");
  const juicebox = pluginById("juicebox");
  assert.equal(juicebox?.category, "hiring");
  assert.equal(juicebox?.mcp, "https://mcp.juicebox.ai/v1");
  assert.equal(juicebox?.signIn, "mcp");
  assert.equal(juicebox?.oauthApp, undefined, "Juicebox registers clients dynamically; no app of ours");
  assert.equal(pluginStatus(juicebox), "needs_auth");
});

test("Granola uses the shared MCP sign-in and is available to mates", async () => {
  const { pluginById, pluginStatus } = await import("../apps/web/convex/lib/matePlugins.ts");
  const granola = pluginById("granola");
  assert.equal(granola?.category, "productivity");
  assert.equal(granola?.mcp, "https://mcp.granola.ai/mcp");
  assert.equal(pluginStatus(granola), "needs_auth");
});

test("OAuth completion rejects a caller-supplied token endpoint", async () => {
  const { verifyMcpOauthSource } = await import("../apps/web/convex/lib/mcpOauth.ts");
  const fetcher = async (url) => {
    if (url.includes("oauth-protected-resource")) return Response.json({ resource: MCP, authorization_servers: [AS] });
    return Response.json({ authorization_endpoint: `${AS}/oauth/authorize`, token_endpoint: `${AS}/oauth/token` });
  };
  await assert.rejects(
    verifyMcpOauthSource(MCP, { resource: MCP, authorizationServer: AS, tokenEndpoint: "https://attacker.example/token" }, fetcher),
    /OAuth server changed or is invalid/,
  );
  await assert.doesNotReject(verifyMcpOauthSource(MCP, { resource: MCP, authorizationServer: AS, tokenEndpoint: `${AS}/oauth/token` }, fetcher));
});

test("OAuth pending state is separate per flow and bound to its initiating user", async () => {
  const { oauthCookieName, validPending } = await import("../apps/web/src/lib/mates/mcp-oauth-cookie.ts");
  assert.notEqual(oauthCookieName("first"), oauthCookieName("second"));
  const pending = { state: "first", pluginId: "github", userId: "user-a" };
  assert.equal(validPending(pending, "user-a", "github", "first"), true);
  assert.equal(validPending(pending, "user-b", "github", "first"), false);
  assert.equal(validPending(pending, "user-a", "github", "second"), false);
});

// GitHub signs in through a registered app (lib/matePlugins oauthApp). The
// actions below run against the real handlers with fetch stubbed: GitHub's
// published metadata, and a token endpoint that records what it was sent.
const GITHUB_MCP = "https://api.githubcopilot.com/mcp/";
const GITHUB_AS = "https://github.com/login/oauth";
const GITHUB_TOKEN = "https://github.com/login/oauth/access_token";

function withGithubEnv(env, run) {
  const saved = {};
  const keys = ["GITHUB_MATE_CLIENT_ID", "GITHUB_MATE_CLIENT_SECRET", "AI_KEY_ENC_SECRET", "FLUE_AGENT_SECRET"];
  for (const k of keys) saved[k] = process.env[k];
  Object.assign(process.env, { AI_KEY_ENC_SECRET: "test-key", FLUE_AGENT_SECRET: "glue" }, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/.well-known/oauth-protected-resource")) return Response.json({ resource: GITHUB_MCP, authorization_servers: [GITHUB_AS] });
    if (u.includes("/.well-known/oauth-authorization-server")) return Response.json({ authorization_endpoint: `${GITHUB_AS}/authorize`, token_endpoint: GITHUB_TOKEN });
    if (u === GITHUB_TOKEN) {
      sent.push(Object.fromEntries(new URLSearchParams(init.body)));
      return Response.json({ access_token: "ghu_new", refresh_token: "ghr_new", expires_in: 28_800 });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  return Promise.resolve(run(sent)).finally(() => {
    globalThis.fetch = realFetch;
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

const githubSignIn = (overrides = {}) => ({
  organizationId: "organizations:team", pluginId: "github", code: "code", codeVerifier: "verifier",
  redirectUri: "https://app.example.com/api/mates/plugins/github/callback",
  clientId: "github-app", resource: GITHUB_MCP, authorizationServer: GITHUB_AS, tokenEndpoint: GITHUB_TOKEN,
  ...overrides,
});

function actionCtx() {
  const stored = [];
  return {
    stored,
    ctx: {
      runQuery: async () => "users:owner",
      runMutation: async (_ref, args) => { stored.push(args); },
    },
  };
}

test("a GitHub sign-in must be to this deployment's app", async () => {
  const { completeOAuth } = await import("../apps/web/convex/mates/pluginConnections.ts");
  await withGithubEnv({ GITHUB_MATE_CLIENT_ID: "github-app", GITHUB_MATE_CLIENT_SECRET: "shh" }, async (sent) => {
    for (const bad of [{ clientId: "someone-else" }, { tokenEndpoint: "https://attacker.example/token" }, { resource: "https://evil.example/mcp" }]) {
      const { ctx } = actionCtx();
      await assert.rejects(completeOAuth._handler(ctx, githubSignIn(bad)), /does not match its app/);
    }
    assert.equal(sent.length, 0, "nothing reached a token endpoint");

    const { ctx, stored } = actionCtx();
    await completeOAuth._handler(ctx, githubSignIn());
    assert.equal(sent[0].client_secret, "shh");
    assert.equal(sent[0].resource, undefined, "GitHub is not sent the MCP resource");
    assert.equal(stored[0].tokenEndpoint, GITHUB_TOKEN);
  });
  await withGithubEnv({ GITHUB_MATE_CLIENT_ID: "github-app", GITHUB_MATE_CLIENT_SECRET: undefined }, async () => {
    const { ctx } = actionCtx();
    await assert.rejects(completeOAuth._handler(ctx, githubSignIn()), /not configured/);
  });
});

test("a GitHub refresh sends the app's secret and does not rediscover the server", async () => {
  const { tokenForAgent } = await import("../apps/web/convex/mates/pluginConnections.ts");
  const { encryptSecret } = await import("../apps/web/convex/lib/keycrypto.ts");
  await withGithubEnv({ GITHUB_MATE_CLIENT_ID: "github-app", GITHUB_MATE_CLIENT_SECRET: "shh" }, async (sent) => {
    const row = {
      _id: "matePluginConnections:1", pluginId: "github", clientId: "github-app", resource: GITHUB_MCP,
      authorizationServer: GITHUB_AS, tokenEndpoint: GITHUB_TOKEN, expiresAt: 0,
      encryptedAccessToken: await encryptSecret("ghu_old"), encryptedRefreshToken: await encryptSecret("ghr_old"),
    };
    const ctx = { runQuery: async () => row, runMutation: async () => {} };
    const token = await tokenForAgent._handler(ctx, { mateId: "mates:1", pluginId: "github", secret: "glue" });
    assert.equal(token, "ghu_new");
    assert.equal(sent.length, 1, "only the token endpoint was called");
    assert.equal(sent[0].grant_type, "refresh_token");
    assert.equal(sent[0].client_secret, "shh");
    assert.equal(sent[0].resource, undefined);
  });
});

test("an app the deployment holds no credentials for reads Soon", async () => {
  const { pluginById, pluginStatus } = await import("../apps/web/convex/lib/matePlugins.ts");
  const { unconfiguredOauthApps } = await import("../apps/web/convex/lib/oauthApps.ts");
  const github = pluginById("github");
  assert.ok(unconfiguredOauthApps({}).includes("github"));
  assert.ok(!unconfiguredOauthApps({ GITHUB_MATE_CLIENT_ID: "id", GITHUB_MATE_CLIENT_SECRET: "secret" }).includes("github"));
  assert.equal(pluginStatus(github, new Set(["github"])), "soon");
  assert.equal(pluginStatus(github, new Set()), "needs_auth");
  assert.equal(pluginStatus(pluginById("ashby"), new Set(["github"])), "needs_auth", "other plugins are unaffected");
});

test("a delayed OAuth callback cannot restore a plugin the owner removed", async () => {
  const { store } = await import("../apps/web/convex/mates/pluginConnections.ts");
  const inserts = [];
  const ctx = {
    db: {
      query: () => ({ withIndex: () => ({ first: async () => null }) }),
      insert: async (table, row) => { inserts.push({ table, row }); },
    },
  };
  await assert.rejects(store._handler(ctx, {
    organizationId: "organizations:team", ownerId: "users:owner", pluginId: "github",
    resource: GITHUB_MCP, authorizationServer: GITHUB_AS, tokenEndpoint: GITHUB_TOKEN,
    clientId: "github-app", encryptedAccessToken: "encrypted",
  }), /removed|no longer enabled/i);
  assert.deepEqual(inserts, []);
});

test("a Soon plugin cannot start MCP sign-in through the public action", async () => {
  const { completeOAuth } = await import("../apps/web/convex/mates/pluginConnections.ts");
  const { ctx } = actionCtx();
  const fetcher = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("metadata must not be fetched"); };
  try {
    await assert.rejects(
      completeOAuth._handler(ctx, githubSignIn({ pluginId: "figma" })),
      /not available/i,
    );
  } finally {
    globalThis.fetch = fetcher;
  }
});
