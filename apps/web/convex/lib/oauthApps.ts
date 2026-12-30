import { ConvexError } from "convex/values";
import { PLUGINS, type PluginDefinition } from "./matePlugins";

// The credentials of a plugin's registered OAuth app (lib/matePlugins
// PluginOauthApp), read from the Convex environment, and the check every
// sign-in and refresh to it passes: the connection must name this app's
// client, its token endpoint and what the token is for (the plugin's MCP
// server, or the app's own resource), whatever a caller or an older row
// says.

type Env = Record<string, string | undefined>;

export function oauthAppCredentials(
  plugin: PluginDefinition,
  env: Env = process.env,
): { clientId: string; clientSecret: string } | null {
  const app = plugin.oauthApp;
  if (!app) return null;
  const clientId = env[app.clientIdEnv]?.trim();
  const clientSecret = env[app.clientSecretEnv]?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Plugin ids whose app this deployment cannot sign in to. */
export function unconfiguredOauthApps(env: Env = process.env): string[] {
  return PLUGINS.filter((p) => p.oauthApp && !oauthAppCredentials(p, env)).map((p) => p.id);
}

/**
 * The client secret for a sign-in or refresh through a plugin's app, once
 * the connection is shown to be to that app. Throws the message the owner
 * sees otherwise.
 */
export function requireOauthAppConnection(
  plugin: PluginDefinition,
  connection: { clientId: string; tokenEndpoint: string; resource: string },
  env: Env = process.env,
): string {
  const app = plugin.oauthApp;
  if (!app) throw new ConvexError(`${plugin.name} does not sign in through an app`);
  const credentials = oauthAppCredentials(plugin, env);
  if (!credentials) throw new ConvexError(`${plugin.name} is not configured for this workspace`);
  if (
    connection.clientId !== credentials.clientId ||
    connection.tokenEndpoint !== app.tokenEndpoint ||
    connection.resource !== (app.resource ?? plugin.mcp)
  ) {
    throw new ConvexError(`${plugin.name} sign-in does not match its app; sign in again`);
  }
  return credentials.clientSecret;
}
