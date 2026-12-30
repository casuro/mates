// The plugin catalog: what a mate can be given beyond its own computer.
// Plain data, no server imports, so the browser bundles this file too (the
// same shape as lib/agentTeamShapes).
//
// The catalog is deliberately bounded by what flue can actually wire, so
// nothing here is a promise we cannot keep. A plugin offers one or both of
// flue's two mechanisms:
//
// - `channel` names a flue channel blueprint (`flue add channel <name>`):
//   verified inbound webhooks, so a person reaches the mate from somewhere
//   else and the reply goes back the same way. Flue publishes seventeen,
//   and every one of them is in here. That is a door into a machine
//   holding the owner's logins, which is why linking binds to one person.
// - `mcp` is a remote MCP server for useMcpConnection(). The mate gains
//   that service's toolset and acts there directly, instead of clicking
//   through it in its browser. Every URL below answers an MCP initialize
//   with a 401 and OAuth resource metadata, so they are real endpoints,
//   not guesses.
//
// - `skill` marks a plugin backed by a skill in the mate (apps/agents/flue/src/
//   skills/<id>/SKILL.md): what the mate knows about working that product
//   in its browser, mounted only for owners who added the plugin. It needs
//   no connection, so it is available today; a channel or MCP server is
//   the upgrade behind it.
//
// Anything with none of the three is "soon": in the catalog so people can
// see where this is going, and honestly unavailable until one exists.
// Credentials are not here. This is what the owner browses and chooses;
// what a plugin talks to belongs with the wiring that talks to it.

import { editionPlugins } from "./editionPlugins";
import { slackOauth } from "./slackApi";
import { PRODUCT_NAME } from "./product";

/**
 * Google's remote MCP servers (Gmail, Calendar) sign in through one Google
 * Cloud OAuth client of ours, marked "for an AI-powered agent", because
 * Google registers no clients dynamically.
 * The client id lives in the web app and Convex, the secret in Convex only.
 */
function googleApp(scopes: string[]): PluginOauthApp {
  return {
    clientIdEnv: "GOOGLE_MATE_CLIENT_ID",
    clientSecretEnv: "GOOGLE_MATE_CLIENT_SECRET",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    // A Google token is bound by its scopes, not by RFC 8707 `resource`.
    sendResource: false,
    scopes,
    // Google hands out a refresh token only for offline access, and only
    // on a consent prompt; without both the owner signs in again every hour.
    authorizeParams: { access_type: "offline", prompt: "consent" },
    permissionsUrl: "https://myaccount.google.com/permissions",
    revokeHint:
      `Google keeps the grant. Remove ${PRODUCT_NAME} under Google Account > Security > Third-party apps to end access there too.`,
  };
}

export type PluginKind = "chat" | "tools";

export type PluginStatus =
  /** Needs the owner to authorise it first. */
  | "needs_auth"
  /** Visible but not connectable: flue has no channel and there is no server. */
  | "soon";

/** The channel blueprints flue publishes, verbatim. */
export type FlueChannel =
  | "slack"
  | "discord"
  | "teams"
  | "google-chat"
  | "telegram"
  | "whatsapp"
  | "messenger"
  | "twilio"
  | "github"
  | "linear"
  | "notion"
  | "intercom"
  | "zendesk"
  | "stripe"
  | "shopify"
  | "resend"
  | "salesforce-marketing-cloud";

export type PluginCategory =
  | "communication"
  | "support"
  | "hiring"
  | "productivity"
  | "design"
  | "developer"
  | "commerce"
  | "credentials";

/** What a token endpoint handed back, in one shape whatever its dialect. */
export interface OauthTokens {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms, absent when the server did not say. */
  expiresAt?: number;
  scope?: string;
  /** Who signed in, as the provider's webhooks will name them. */
  account?: OauthAccount;
}

export interface OauthAccount {
  teamId: string;
  userId: string;
}

export interface OauthCredentials {
  clientId: string;
  clientSecret: string;
}

/**
 * How a plugin with `signIn: "app"` talks to its provider's OAuth, where
 * that departs from the MCP flow: no discovery, no client registration,
 * and the provider's own URL and token-response shapes. Pure functions
 * over fetch, so this file stays safe for the browser.
 */
export interface DirectOauth {
  /** The page the owner is sent to; `state` ties the callback to that browser. */
  authorizeUrl(options: { clientId: string; redirectUri: string; state: string; scopes: string[] }): string;
  /** The code the callback brought, exchanged. Must say who signed in (`account`). */
  exchange(grant: { code: string; redirectUri: string }, credentials: OauthCredentials): Promise<OauthTokens>;
  /** A fresh access token; the refresh token comes back too, rotated or not. */
  refresh(refreshToken: string, credentials: OauthCredentials): Promise<OauthTokens>;
}

/**
 * A pre-registered OAuth app, for a server whose authorization server does
 * not register clients dynamically (GitHub) or a product with no MCP server
 * at all (Slack). The credentials live in the environment under these
 * names: the client id in the web app (the connect route) and in Convex,
 * the secret in Convex only.
 */
export interface PluginOauthApp {
  clientIdEnv: string;
  clientSecretEnv: string;
  /** The only token endpoint a sign-in to this app may use. */
  tokenEndpoint: string;
  /** What the token is for, when the plugin has no MCP server to name it. */
  resource?: string;
  /** Whether its authorization server takes RFC 8707 `resource`. */
  sendResource: boolean;
  /** Scopes to ask for; empty when the app's own permissions decide. */
  scopes: string[];
  /**
   * Extra query parameters on the authorize URL, for a provider whose
   * refresh token has to be asked for (Google: `access_type=offline` and
   * `prompt=consent`, or the owner signs in again every hour).
   */
  authorizeParams?: Record<string, string>;
  /** The provider's own OAuth dialect; required with `signIn: "app"`. */
  direct?: DirectOauth;
  /** Where the owner reviews what the app may do. */
  permissionsUrl?: string;
  /** Said on removal: the provider keeps its grant until revoked there. */
  revokeHint?: string;
}

export interface PluginDefinition {
  id: string;
  name: string;
  category: PluginCategory;
  /** One line, in the owner's terms: what the mate can do with it. */
  blurb: string;
  /** Tile colour behind the monogram, and behind a white mark. */
  tint: string;
  /** /public path to a logo, when we have one. */
  logo?: string;
  /** The mark is white, so it needs the brand colour behind it, not paper. */
  logoOnTint?: boolean;
  /** flue channel blueprint; people reach the mate through it. */
  channel?: FlueChannel;
  /** Remote MCP server URL; the mate acts through its tools. */
  mcp?: string;
  /**
   * How the owner signs in, and so whether Connect on the tile is offered.
   * "mcp": the server's sign-in is verified end to end (discovery, dynamic
   * client registration, PKCE, refresh). "app": the product's own OAuth
   * app, described by `oauthApp.direct`, for a product with no MCP server.
   * Without this a server is listed but not offered: several catalog
   * servers still need a pre-registered client or answer discovery
   * differently.
   */
  signIn?: "mcp" | "app";
  /** Signs in through a registered app rather than dynamic registration. */
  oauthApp?: PluginOauthApp;
  /** A skill in the mate teaches it the product in its browser. */
  skill?: boolean;
  /** Shown first, the way a store leads with a few. */
  featured?: boolean;
}

export const PLUGIN_CATEGORIES: { id: PluginCategory; label: string }[] = [
  { id: "communication", label: "Chat and messaging" },
  { id: "hiring", label: "Hiring" },
  { id: "productivity", label: "Work tracking" },
  { id: "support", label: "Support" },
  { id: "developer", label: "Developer" },
  { id: "design", label: "Design" },
  { id: "commerce", label: "Commerce" },
  { id: "credentials", label: "Login and credentials" },
];

export const PLUGINS: PluginDefinition[] = editionPlugins([
  // --- Chat and messaging: how people reach the mate ---
  {
    id: "slack",
    name: "Slack",
    skill: true,
    category: "communication",
    blurb: "Mention the mate in a thread and it joins the conversation.",
    tint: "#4A154B",
    logo: "/plugins/slack.svg",
    channel: "slack",
    // Slack has no MCP server and registers no clients: a Slack app of our
    // own, signed in to directly. The bot token is
    // all v1 asks for; search needs a user token and is a later decision.
    signIn: "app",
    oauthApp: {
      clientIdEnv: "SLACK_CLIENT_ID",
      clientSecretEnv: "SLACK_CLIENT_SECRET",
      tokenEndpoint: "https://slack.com/api/oauth.v2.access",
      resource: "https://slack.com/api",
      sendResource: false,
      scopes: ["app_mentions:read", "im:history", "im:write", "channels:history", "groups:history", "chat:write", "reactions:write", "assistant:write", "files:write"],
      direct: slackOauth,
      revokeHint:
        `The ${PRODUCT_NAME} app stays installed in Slack. Remove it under the workspace's Apps to end access there too.`,
    },
    featured: true,
  },
  {
    id: "telegram",
    name: "Telegram",
    category: "communication",
    blurb: "Message the mate from your phone; it answers in the same chat.",
    tint: "#2AABEE",
    logo: "/plugins/telegram.svg",
    channel: "telegram",
    featured: true,
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    category: "communication",
    blurb: "Reach the mate on WhatsApp Business.",
    tint: "#25D366",
    logo: "/plugins/whatsapp.svg",
    channel: "whatsapp",
  },
  {
    id: "discord",
    name: "Discord",
    category: "communication",
    blurb: "Put the mate in a server and let it answer where people talk.",
    tint: "#5865F2",
    logo: "/plugins/discord.svg",
    channel: "discord",
  },
  {
    id: "teams",
    name: "Microsoft Teams",
    category: "communication",
    blurb: "Message the mate from Teams, in a channel or one to one.",
    tint: "#4B53BC",
    logo: "/plugins/teams.svg",
    channel: "teams",
  },
  {
    id: "google-chat",
    name: "Google Chat",
    category: "communication",
    blurb: "Add the mate to a space and it replies in the thread.",
    tint: "#1A73E8",
    logo: "/plugins/google-chat.svg",
    channel: "google-chat",
  },
  {
    id: "messenger",
    name: "Messenger",
    category: "communication",
    blurb: "Answer people who write to your Facebook page.",
    tint: "#0084FF",
    logo: "/plugins/messenger.svg",
    channel: "messenger",
  },
  {
    id: "twilio",
    name: "Twilio",
    category: "communication",
    blurb: "Take SMS and calls on a number of the mate's own.",
    tint: "#F22F46",
    logo: "/plugins/twilio.svg",
    channel: "twilio",
  },
  {
    id: "resend",
    name: "Resend",
    category: "communication",
    blurb: "Let the mate act on mail sent to an address of its own.",
    tint: "#111827",
    logo: "/plugins/resend.svg",
    logoOnTint: true,
    channel: "resend",
    mcp: "https://mcp.resend.com/mcp",
    signIn: "mcp",
  },

  // --- Hiring: the systems Casuro already speaks to ---
  {
    id: "greenhouse",
    name: "Greenhouse",
    skill: true,
    category: "hiring",
    blurb: "Look up applications, scorecards and interview kits.",
    tint: "#2A9D57",
    logo: "/plugins/greenhouse.svg",
    mcp: "https://mcp.greenhouse.io/mcp",
    signIn: "mcp",
  },
  {
    id: "ashby",
    name: "Ashby",
    skill: true,
    category: "hiring",
    blurb: "Read candidates and move them through your pipeline.",
    tint: "#3D2FC4",
    logo: "/plugins/ashby.svg",
    logoOnTint: true,
    mcp: "https://mcp.ashbyhq.com/mcp/v1",
    signIn: "mcp",
  },
  {
    id: "juicebox",
    name: "Juicebox",
    category: "hiring",
    blurb: "Read sourcing analytics and shortlists, and start sourcing agents.",
    tint: "#000000",
    logo: "/plugins/juicebox.png",
    // Juicebox's remote server (docs.juicebox.ai/juicebox-mcp): OAuth with
    // dynamic registration, PKCE and refresh, scopes analytics:read and
    // agents:write. It exposes analytics, a project's shortlist and the
    // sourcing agents, not an open people search; a sign-in lasts 30 days.
    mcp: "https://mcp.juicebox.ai/v1",
    signIn: "mcp",
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    skill: true,
    category: "hiring",
    blurb: "Find profiles and draft outreach. Uses the mate's browser.",
    tint: "#0A66C2",
    logo: "/plugins/linkedin.svg",
  },

  // --- Work tracking ---
  {
    id: "granola",
    name: "Granola",
    category: "productivity",
    blurb: "Find meeting notes, decisions and action items from your Granola account.",
    // Granola's mark is its dark spiral on this green everywhere it
    // appears, so the tint stays behind it like a white mark's would.
    tint: "#B2C248",
    logo: "/plugins/granola.png",
    logoOnTint: true,
    mcp: "https://mcp.granola.ai/mcp",
    signIn: "mcp",
  },
  {
    id: "linear",
    name: "Linear",
    skill: true,
    category: "productivity",
    blurb: "Find issues, file them, move them through a cycle.",
    tint: "#5E6AD2",
    logo: "/plugins/linear.svg",
    channel: "linear",
    mcp: "https://mcp.linear.app/mcp",
    signIn: "mcp",
    featured: true,
  },
  {
    id: "notion",
    name: "Notion",
    skill: true,
    category: "productivity",
    blurb: "Read and write pages and databases.",
    tint: "#111827",
    logo: "/plugins/notion.svg",
    channel: "notion",
    mcp: "https://mcp.notion.com/mcp",
    signIn: "mcp",
    featured: true,
  },
  {
    id: "asana",
    name: "Asana",
    category: "productivity",
    blurb: "Track tasks and projects, and file new ones.",
    tint: "#F06A6A",
    logo: "/plugins/asana.svg",
    mcp: "https://mcp.asana.com/sse",
    signIn: "mcp",
  },
  {
    id: "atlassian",
    name: "Atlassian",
    category: "productivity",
    blurb: "Work Jira issues and read Confluence pages.",
    tint: "#0052CC",
    logo: "/plugins/atlassian.svg",
    mcp: "https://mcp.atlassian.com/v1/sse",
  },
  {
    id: "airtable",
    name: "Airtable",
    category: "productivity",
    blurb: "Query and update bases.",
    tint: "#18BFFF",
    logo: "/plugins/airtable.svg",
    mcp: "https://mcp.airtable.com/mcp",
    signIn: "mcp",
  },
  {
    id: "zapier",
    name: "Zapier",
    category: "productivity",
    blurb: "Reach anything you have already wired up in Zapier.",
    tint: "#FF4F00",
    logo: "/plugins/zapier.svg",
    mcp: "https://mcp.zapier.com/api/mcp/mcp",
    signIn: "mcp",
  },
  {
    id: "google-calendar",
    name: "Google Calendar",
    skill: true,
    category: "productivity",
    blurb: "Read your week, find a free slot and book meetings.",
    tint: "#1A73E8",
    logo: "/plugins/google-calendar.svg",
    // Google's own remote Calendar MCP server (Workspace Developer
    // Preview). Reading needs the two read-only scopes; creating, updating
    // and answering events needs calendar.events, which is sensitive.
    mcp: "https://calendarmcp.googleapis.com/mcp/v1",
    signIn: "mcp",
    oauthApp: googleApp([
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
      "https://www.googleapis.com/auth/calendar.events.freebusy",
      "https://www.googleapis.com/auth/calendar.events",
    ]),
    featured: true,
  },
  {
    id: "gmail",
    name: "Gmail",
    skill: true,
    category: "productivity",
    blurb: "Find what needs you, read threads and draft replies.",
    tint: "#EA4335",
    logo: "/plugins/gmail.svg",
    // Google's own remote Gmail MCP server (Workspace Developer Preview).
    // Read and draft only: the server has no send tool, and the full
    // mailbox and modify scopes it also advertises are never asked for,
    // so trash, spam and settings stay the owner's.
    mcp: "https://gmailmcp.googleapis.com/mcp/v1",
    signIn: "mcp",
    oauthApp: googleApp([
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
    ]),
    featured: true,
  },
  {
    id: "google-drive",
    name: "Google Drive",
    skill: true,
    category: "productivity",
    blurb: "Search, read and share files.",
    tint: "#FBBC04",
    logo: "/plugins/google-drive.svg",
  },

  // --- Support ---
  {
    id: "intercom",
    name: "Intercom",
    category: "support",
    blurb: "Pick up conversations and answer from your inbox.",
    tint: "#1F8DED",
    logo: "/plugins/intercom.svg",
    channel: "intercom",
    mcp: "https://mcp.intercom.com/mcp",
  },
  {
    id: "zendesk",
    name: "Zendesk",
    category: "support",
    blurb: "Read tickets, reply, and move them along.",
    tint: "#03363D",
    logo: "/plugins/zendesk.svg",
    channel: "zendesk",
    mcp: "https://mcp.zendesk.com/mcp",
  },

  // --- Developer ---
  {
    id: "github",
    name: "GitHub",
    skill: true,
    category: "developer",
    blurb: "Read repositories and issues, and act on what lands.",
    tint: "#24292F",
    logo: "/plugins/github.svg",
    channel: "github",
    mcp: "https://api.githubcopilot.com/mcp/",
    signIn: "mcp",
    // A GitHub App: its remote MCP server has no dynamic registration, and
    // GitHub rejects the MCP `resource` parameter.
    oauthApp: {
      clientIdEnv: "GITHUB_MATE_CLIENT_ID",
      clientSecretEnv: "GITHUB_MATE_CLIENT_SECRET",
      tokenEndpoint: "https://github.com/login/oauth/access_token",
      sendResource: false,
      scopes: [],
      permissionsUrl: "https://github.com/settings/installations",
      revokeHint:
        "GitHub authorization remains. Revoke it in GitHub Settings > Applications > Authorized GitHub Apps to end access everywhere.",
    },
    featured: true,
  },
  {
    id: "sentry",
    name: "Sentry",
    category: "developer",
    blurb: "Look into errors and the releases that caused them.",
    tint: "#362D59",
    logo: "/plugins/sentry.svg",
    mcp: "https://mcp.sentry.dev/mcp",
    signIn: "mcp",
  },
  {
    id: "vercel",
    name: "Vercel",
    category: "developer",
    blurb: "Check deployments, logs and projects.",
    tint: "#000000",
    logo: "/plugins/vercel.svg",
    logoOnTint: true,
    mcp: "https://mcp.vercel.com",
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    category: "developer",
    blurb: "Read your zones, workers and analytics.",
    tint: "#F38020",
    logo: "/plugins/cloudflare.svg",
    mcp: "https://mcp.cloudflare.com/mcp",
    signIn: "mcp",
  },

  // --- Design ---
  {
    id: "figma",
    name: "Figma",
    category: "design",
    blurb: "Read files and frames, and pull what a design specifies.",
    tint: "#F24E1E",
    logo: "/plugins/figma.svg",
    // Figma answers every dynamic registration with 403: it wants a
    // pre-registered app, like Slack. Soon until the flow carries one.
    mcp: "https://mcp.figma.com/mcp",
  },
  {
    id: "canva",
    name: "Canva",
    category: "design",
    blurb: "Make and edit designs from a brand template.",
    tint: "#00C4CC",
    logo: "/plugins/canva.svg",
    mcp: "https://mcp.canva.com/mcp",
    signIn: "mcp",
  },

  // --- Commerce ---
  {
    id: "stripe",
    name: "Stripe",
    skill: true,
    category: "commerce",
    blurb: "Look up customers, payments and invoices.",
    tint: "#635BFF",
    logo: "/plugins/stripe.svg",
    channel: "stripe",
    mcp: "https://mcp.stripe.com",
  },
  {
    id: "shopify",
    name: "Shopify",
    category: "commerce",
    blurb: "React to orders and answer about them.",
    tint: "#95BF47",
    logo: "/plugins/shopify.svg",
    channel: "shopify",
  },
  {
    id: "paypal",
    name: "PayPal",
    category: "commerce",
    blurb: "Look up transactions, invoices and disputes.",
    tint: "#003087",
    logo: "/plugins/paypal.svg",
    mcp: "https://mcp.paypal.com/mcp",
    signIn: "mcp",
  },
  {
    id: "hubspot",
    name: "HubSpot",
    category: "commerce",
    blurb: "Read and update contacts, deals and companies.",
    tint: "#FF7A59",
    logo: "/plugins/hubspot.svg",
    mcp: "https://mcp.hubspot.com/anthropic",
  },
  {
    id: "salesforce-marketing-cloud",
    name: "Salesforce Marketing Cloud",
    category: "commerce",
    blurb: "Act on journey and subscriber events as they fire.",
    tint: "#00A1E0",
    logo: "/plugins/salesforce-marketing-cloud.svg",
    channel: "salesforce-marketing-cloud",
  },

  // --- Credentials ---
  {
    id: "1password",
    name: "1Password",
    category: "credentials",
    blurb: "Share a vault so the mate can sign in without you watching.",
    tint: "#0572EC",
    logo: "/plugins/1password.svg",
    logoOnTint: true,
  },
]);

/** What this plugin gives a mate: an inbound door, outbound tools, or both. */
export function pluginKinds(plugin: PluginDefinition): PluginKind[] {
  const kinds: PluginKind[] = [];
  if (plugin.channel) kinds.push("chat");
  // A direct app's tools are the agent's own (apps/agents/flue/src/channels).
  if (plugin.mcp || plugin.signIn === "app") kinds.push("tools");
  return kinds;
}

/**
 * Derived, never stored: a plugin is on offer only when the owner can
 * connect their account to it today, which means a sign-in (`signIn`)
 * or Telegram's own link flow. A browser skill on its own is not a
 * connection, so a skill-only plugin reads Soon like a channel with no
 * wiring yet; the skill still mounts for owners who added it while it
 * was on offer. A plugin that signs in through a registered app is on
 * offer only where the deployment holds that app's credentials
 * (`unconfigured`, from mates.plugins.unconfigured).
 */
export function pluginStatus(
  plugin: PluginDefinition,
  /** Plugins whose OAuth app this deployment has no credentials for. */
  unconfigured?: ReadonlySet<string>,
): PluginStatus {
  if (plugin.oauthApp && unconfigured?.has(plugin.id)) return "soon";
  if (plugin.signIn || plugin.id === "telegram") return "needs_auth";
  return "soon";
}

export function pluginById(id: string): PluginDefinition | undefined {
  return PLUGINS.find((p) => p.id === id);
}

/** Name and blurb, case-insensitive, for the search field. */
export function searchPlugins(query: string): PluginDefinition[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return PLUGINS.filter(
    (p) =>
      p.name.toLowerCase().includes(q) || p.blurb.toLowerCase().includes(q),
  );
}
