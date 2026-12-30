import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { PLUGINS, pluginById, pluginKinds, pluginStatus } from "../apps/web/convex/lib/matePlugins.ts";
import { requireOauthAppConnection, unconfiguredOauthApps } from "../apps/web/convex/lib/oauthApps.ts";
import { authorizeUrl } from "../apps/web/convex/lib/mcpOauth.ts";
import { CORE_MCP_TOOLS } from "../apps/agents/flue/src/mate-tools.ts";

// Gmail and Google Calendar as Google's own remote MCP servers, signed in
// through one Google Cloud client of ours.

const GOOGLE = ["gmail", "google-calendar"];
const ENV = { GOOGLE_MATE_CLIENT_ID: "cid.apps.googleusercontent.com", GOOGLE_MATE_CLIENT_SECRET: "shh" };

test("both Google plugins are Google's MCP servers behind one registered app", () => {
  for (const id of GOOGLE) {
    const plugin = pluginById(id);
    expect(plugin.mcp).toMatch(/^https:\/\/\w+mcp\.googleapis\.com\/mcp\/v1$/);
    expect(plugin.signIn).toBe("mcp");
    expect(plugin.oauthApp.clientIdEnv).toBe("GOOGLE_MATE_CLIENT_ID");
    expect(plugin.oauthApp.clientSecretEnv).toBe("GOOGLE_MATE_CLIENT_SECRET");
    expect(plugin.oauthApp.tokenEndpoint).toBe("https://oauth2.googleapis.com/token");
    expect(plugin.oauthApp.sendResource).toBe(false);
    expect(plugin.oauthApp.authorizeParams).toEqual({ access_type: "offline", prompt: "consent" });
    expect(pluginKinds(plugin)).toEqual(["tools"]);
    expect(plugin.blurb).not.toMatch(/browser/);
  }
});

test("the scopes are the least the servers need: no full mailbox, no modify, no calendar-wide write", () => {
  const gmail = pluginById("gmail").oauthApp.scopes;
  expect(gmail).toEqual(["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"]);
  const calendar = pluginById("google-calendar").oauthApp.scopes;
  expect(calendar).toContain("https://www.googleapis.com/auth/calendar.events");
  expect(calendar).not.toContain("https://www.googleapis.com/auth/calendar");
  for (const scope of [...gmail, ...calendar]) expect(scope).not.toMatch(/mail\.google\.com|gmail\.modify|settings/);
});

test("the plugins read Soon until the deployment holds the Google client, then need a sign-in", () => {
  const without = new Set(unconfiguredOauthApps({}));
  const withApp = new Set(unconfiguredOauthApps(ENV));
  for (const id of GOOGLE) {
    expect(without.has(id)).toBe(true);
    expect(withApp.has(id)).toBe(false);
    expect(pluginStatus(pluginById(id), without)).toBe("soon");
    expect(pluginStatus(pluginById(id), withApp)).toBe("needs_auth");
  }
});

test("the authorize URL asks Google for offline access and a consent prompt, with the catalog's scopes and no resource", () => {
  const plugin = pluginById("gmail");
  const server = {
    resource: plugin.mcp, authorizationServer: "https://accounts.google.com/",
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth", tokenEndpoint: plugin.oauthApp.tokenEndpoint,
    scopes: ["https://mail.google.com/"],
  };
  const url = new URL(authorizeUrl({ ...server, scopes: plugin.oauthApp.scopes }, {
    clientId: ENV.GOOGLE_MATE_CLIENT_ID, redirectUri: "https://app.acme.example/api/mates/plugins/gmail/callback", state: "s", challenge: "c",
    includeResource: plugin.oauthApp.sendResource, extraParams: plugin.oauthApp.authorizeParams,
  }));
  expect(url.searchParams.get("access_type")).toBe("offline");
  expect(url.searchParams.get("prompt")).toBe("consent");
  expect(url.searchParams.get("scope")).toBe(plugin.oauthApp.scopes.join(" "));
  expect(url.searchParams.get("resource")).toBeNull();
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
});

test("extra authorize parameters never override the protocol's own", () => {
  const url = new URL(authorizeUrl(
    { resource: "https://r.example.com/mcp", authorizationServer: "https://as.example.com", authorizationEndpoint: "https://as.example.com/auth", tokenEndpoint: "https://as.example.com/token", scopes: [] },
    { clientId: "a", redirectUri: "https://x.example.com/cb", state: "real", challenge: "c", extraParams: { state: "forged", prompt: "consent" } },
  ));
  expect(url.searchParams.get("state")).toBe("real");
  expect(url.searchParams.get("prompt")).toBe("consent");
});

test("a sign-in to Google's servers passes the registered-app check with the endpoints discovery returns", () => {
  for (const id of GOOGLE) {
    const plugin = pluginById(id);
    const secret = requireOauthAppConnection(plugin, { clientId: ENV.GOOGLE_MATE_CLIENT_ID, tokenEndpoint: "https://oauth2.googleapis.com/token", resource: plugin.mcp }, ENV);
    expect(secret).toBe("shh");
    expect(() => requireOauthAppConnection(plugin, { clientId: ENV.GOOGLE_MATE_CLIENT_ID, tokenEndpoint: "https://evil.example.com/token", resource: plugin.mcp }, ENV)).toThrow();
  }
});

test("the core lists leave trash, spam and delete to the owner", () => {
  expect(CORE_MCP_TOOLS.gmail).toContain("search_threads");
  expect(CORE_MCP_TOOLS.gmail).toContain("create_draft");
  for (const name of CORE_MCP_TOOLS.gmail) expect(name).not.toMatch(/trash|spam|sensitive/);
  expect(CORE_MCP_TOOLS["google-calendar"]).toContain("list_events");
  expect(CORE_MCP_TOOLS["google-calendar"]).toContain("create_event");
  expect(CORE_MCP_TOOLS["google-calendar"]).not.toContain("delete_event");
});

test("the skills teach the tools, not the browser", () => {
  for (const [id, tool] of [["gmail", "search_threads"], ["google-calendar", "list_events"]]) {
    const skill = readFileSync(new URL(`../apps/agents/flue/src/skills/${id}/SKILL.md`, import.meta.url), "utf8");
    expect(skill).toContain(tool);
    expect(skill).not.toMatch(/in your Chrome|browser_look/);
    expect(skill).toMatch(/never through the browser/);
  }
});

test("every catalog plugin id stays unique", () => {
  expect(new Set(PLUGINS.map((p) => p.id)).size).toBe(PLUGINS.length);
});
