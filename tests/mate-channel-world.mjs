import { beforeAll, afterAll, afterEach } from "bun:test";
import { create, createForAgent, invite } from "../apps/web/convex/mates/channels.ts";
import { agentPrincipal, userPrincipal } from "../apps/web/convex/lib/mateChannels.ts";
import { encryptSecret } from "../apps/web/convex/lib/keycrypto.ts";
import { backend } from "./events-reads-db.mjs";

// The world the channel data and approval tests share: Noor and his mate Nora, John and his mates Jules
// and Jim, Sara and hers. John's Calendar sign-in holds TOKEN, and Google
// is a stub that records every request and answers from canned days.

export const ORG = "org_acme";
const PREFIX = { users: "user_", mates: "mate_", organizations: "org_" };
export const user = (id) => userPrincipal(ORG, `user_${id}`);
export const agent = (id) => agentPrincipal(ORG, `mate_${id}`);
export const SECRET = "glue";
export const TOKEN = "ya29.john-calendar-token";
export const MAIL_TOKEN = "ya29.john-gmail-token";
export const DATE = "2026-10-28";
export const ZONE = "America/Denver";

const savedEnv = {};
const savedFetch = globalThis.fetch;
export function withTestEnv() {
  beforeAll(() => {
    for (const key of ["FLUE_AGENT_SECRET", "AI_KEY_ENC_SECRET", "FLUE_MATE_URL", "FLUE_EVAL_URL"]) savedEnv[key] = process.env[key];
    process.env.FLUE_AGENT_SECRET = SECRET;
    process.env.AI_KEY_ENC_SECRET = "test-encryption-secret";
  });
  afterAll(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  afterEach(() => {
    globalThis.fetch = savedFetch;
  });
}

// A day on John's calendar, with everything Google can send about an event,
// so a test sees what shaping dropped.
export const EVENTS = {
  items: [
    {
      status: "confirmed",
      summary: "Board prep",
      description: "Numbers are bad, do not tell anyone",
      htmlLink: "https://calendar.google.com/event?eid=abc",
      hangoutLink: "https://meet.google.com/abc-defg-hij",
      attachments: [{ fileUrl: "https://drive.google.com/file/d/1" }],
      location: "Room 4",
      start: { dateTime: "2026-10-28T09:00:00-06:00" },
      end: { dateTime: "2026-10-28T10:00:00-06:00" },
      attendees: [
        { email: "john@acme.test", self: true, responseStatus: "accepted" },
        { email: "cfo@acme.test", displayName: "Cass" },
      ],
    },
    {
      status: "confirmed",
      summary: "Doctor",
      visibility: "private",
      location: "Clinic",
      start: { dateTime: "2026-10-28T15:00:00Z" },
      end: { dateTime: "2026-10-28T16:00:00Z" },
    },
    { status: "cancelled", summary: "Old sync", start: { dateTime: "2026-10-28T11:00:00-06:00" }, end: { dateTime: "2026-10-28T12:00:00-06:00" } },
    {
      status: "confirmed",
      summary: "Declined offsite",
      start: { dateTime: "2026-10-28T13:00:00-06:00" },
      end: { dateTime: "2026-10-28T14:00:00-06:00" },
      attendees: [{ email: "john@acme.test", self: true, responseStatus: "declined" }],
    },
  ],
};

export const FREE_BUSY = {
  calendars: {
    primary: {
      busy: [
        { start: "2026-10-28T15:00:00Z", end: "2026-10-28T16:00:00Z" },
        { start: "2026-10-28T15:30:00Z", end: "2026-10-28T17:00:00Z" },
        { start: "2026-10-28T20:00:00Z", end: "2026-10-28T20:30:00Z" },
      ],
    },
  },
};

// John's inbox as Gmail's MCP server structures it (search_threads and
// get_thread), with everything the server sends, so a test sees what the
// level dropped: addresses, bodies, links.
export const THREADS = {
  threads: [
    {
      id: "thread_1",
      messageCount: 2,
      viewUrl: "https://mail.google.com/mail/u/0/#inbox/thread_1",
      messages: [
        {
          id: "msg_1",
          threadId: "thread_1",
          subject: "Q4 hiring plan",
          sender: "Vera Park <vera@acme.test>",
          toRecipients: ["john@acme.test"],
          date: "Tue, 27 Oct 2026 09:12:00 -0600",
          snippet: "Headcount ask attached, the budget line is the problem",
          labelIds: ["INBOX"],
          viewUrl: "https://mail.google.com/mail/u/0/#inbox/msg_1",
        },
        {
          id: "msg_2",
          threadId: "thread_1",
          subject: "Re: Q4 hiring plan",
          sender: "john@acme.test",
          toRecipients: ["vera@acme.test"],
          date: "Tue, 27 Oct 2026 10:00:00 -0600",
          snippet: "Let us review on Thursday",
          labelIds: ["SENT"],
          viewUrl: "https://mail.google.com/mail/u/0/#sent/msg_2",
        },
      ],
    },
  ],
  resultCountEstimate: 1,
};
export const THREAD = {
  id: "thread_1",
  messages: THREADS.threads[0].messages.map((m, i) => ({
    ...m,
    plaintextBody: i === 0 ? "Hi John, the headcount ask is attached. The budget line is the problem. Vera" : "Let us review on Thursday. John",
    htmlBody: "<p>never shared</p>",
    raw: "bmV2ZXIgc2hhcmVk",
  })),
};

/** What Gmail's server lists: the core tools a mate gets, and one it does not (trash_thread), with their input schemas. */
export const GMAIL_TOOLS = [
  { name: "search_threads", description: "Search threads. Natural language queries are fine.", inputSchema: { type: "object", properties: { query: { type: "string", description: "A query string to filter the threads." }, pageSize: { type: "integer" } } } },
  { name: "get_thread", description: "Get one thread by id.", inputSchema: { type: "object", properties: { threadId: { type: "string" } }, required: ["threadId"] } },
  { name: "list_labels", description: "List the labels in the mailbox. Includes system labels.", inputSchema: { type: "object", properties: { includeSystem: { type: "boolean", description: "Whether system labels are included." } } } },
  { name: "trash_thread", description: "Move a thread to the trash.", inputSchema: { type: "object", properties: { threadId: { type: "string" } }, required: ["threadId"] } },
];
export const LABELS = { labels: [{ id: "INBOX", name: "INBOX", type: "system" }, { id: "Label_7", name: "Hiring", type: "user" }] };

/** A JSON-RPC answer as Google's MCP servers give it: one JSON body, no session. */
function mcpAnswer(body, structured) {
  if (body.method === "initialize") return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "stub" } } });
  if (!body.id) return new Response(null, { status: 202 });
  if (body.method === "tools/list") return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: GMAIL_TOOLS } });
  if (body.method === "tools/call") {
    const answer = structured(body.params.name, body.params.arguments);
    if (answer instanceof Error) return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: answer.message }], isError: true } });
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify(answer) }], structuredContent: answer } });
  }
  return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "no such method" } });
}

/**
 * Google, stubbed: every request recorded, a status per path when a test
 * wants a refusal. The Calendar REST endpoints and the Gmail MCP server,
 * whose tools answer from the canned inbox (`mail` overrides one tool).
 */
export function stubGoogle({ status, mail } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (status) return new Response("{}", { status });
    if (String(url).endsWith("/freeBusy")) return Response.json(FREE_BUSY);
    if (String(url).includes("/calendars/primary/events")) return Response.json(EVENTS);
    if (String(url).startsWith("https://gmailmcp.googleapis.com/")) {
      const body = JSON.parse(init.body);
      return mcpAnswer(body, (name, args) => {
        if (mail) {
          const overridden = mail(name, args);
          if (overridden !== undefined) return overridden;
        }
        if (name === "search_threads") return THREADS;
        if (name === "get_thread") return args.threadId === "thread_1" ? THREAD : new Error(`Requested entity was not found: ${args.threadId}`);
        if (name === "list_labels") return LABELS;
        return new Error(`no such tool ${name}`);
      });
    }
    return new Response("not stubbed", { status: 500 });
  };
  return calls;
}

export async function world({ connected = true, refreshToken = false } = {}) {
  const b = backend({
    organizations: [{ _id: ORG, name: "Acme" }],
    users: ["noor", "john", "sara"].map((id) => ({
      _id: `user_${id}`,
      clerkId: `clerk-${id}`,
      firstName: id[0].toUpperCase() + id.slice(1),
      email: `${id}@acme.test`,
    })),
    memberships: ["noor", "john", "sara"].map((id) => ({ _id: `memberships:${id}`, orgId: ORG, userId: `user_${id}`, role: "member", status: "active" })),
    mates: [
      { _id: "mate_nora", organizationId: ORG, ownerId: "user_noor", name: "Nora", instructions: "" },
      { _id: "mate_jules", organizationId: ORG, ownerId: "user_john", name: "Jules", instructions: "", discoverable: "org", timezone: ZONE },
      { _id: "mate_jim", organizationId: ORG, ownerId: "user_john", name: "Jim", instructions: "", timezone: ZONE },
      { _id: "mate_sage", organizationId: ORG, ownerId: "user_sara", name: "Sage", instructions: "" },
    ],
    matePlugins: connected
      ? [
          { organizationId: ORG, ownerId: "user_john", pluginId: "google-calendar", status: "added", addedAt: 1 },
          { organizationId: ORG, ownerId: "user_john", pluginId: "gmail", status: "added", addedAt: 1 },
        ]
      : [],
    matePluginConnections: connected
      ? [
          {
            organizationId: ORG,
            ownerId: "user_john",
            pluginId: "google-calendar",
            resource: "https://calendarmcp.googleapis.com/mcp/v1",
            authorizationServer: "https://accounts.google.com",
            tokenEndpoint: "https://oauth2.googleapis.com/token",
            clientId: "client",
            encryptedAccessToken: await encryptSecret(TOKEN),
            ...(refreshToken ? { encryptedRefreshToken: await encryptSecret("refresh") } : {}),
            connectedAt: 1,
          },
          {
            organizationId: ORG,
            ownerId: "user_john",
            pluginId: "gmail",
            resource: "https://gmailmcp.googleapis.com/mcp/v1",
            authorizationServer: "https://accounts.google.com",
            tokenEndpoint: "https://oauth2.googleapis.com/token",
            clientId: "client",
            encryptedAccessToken: await encryptSecret(MAIL_TOKEN),
            connectedAt: 1,
          },
        ]
      : [],
  });
  const ctx = (clerk) => {
    const execution = b.execution();
    return {
      ...execution,
      auth: { getUserIdentity: async () => (clerk ? { subject: `clerk-${clerk}` } : null) },
      db: { ...execution.db, normalizeId: (table, id) => (typeof id === "string" && id.startsWith(PREFIX[table]) ? id : null) },
    };
  };
  const events = (channelId, type) =>
    (b.tables.mateChannelEvents ?? []).filter((e) => e.channelId === channelId && (!type || e.type === type)).sort((a, c) => a.seq - c.seq);
  const policy = (level, { audience = "org_member", userId = "user_john", mateId, scope = "calendar" } = {}) =>
    b.add("mateSharingPolicies", { organizationId: ORG, ...(userId ? { userId } : {}), ...(mateId ? { mateId } : {}), scope, audience, level, updatedAt: 1 });
  const scheduled = (name) => b.scheduled.filter((job) => job.name === name);
  return { b, ctx, events, policy, scheduled };
}

/** Noor's Nora opens a direct channel with John's Jules from her 1:1 conversation. */
export async function directWithJules(w) {
  const opened = await createForAgent._handler(w.ctx(null), {
    secret: SECRET,
    mateId: "mate_nora",
    type: "direct",
    purpose: "Find a time tomorrow",
    members: [agent("jules")],
    originConversationId: "mate_nora",
  });
  if (!opened.ok) throw new Error(opened.reason);
  return opened.channelId;
}

/** John's own room: him and his two mates. */
export async function johnsRoom(w) {
  const opened = await create._handler(w.ctx("john"), { organizationId: ORG, type: "private", name: "Mine", members: [agent("jules"), agent("jim")] });
  if (!opened.ok) throw new Error(opened.reason);
  return opened.channelId;
}

export async function inviteSara(w, channelId) {
  return await invite._handler(w.ctx("john"), { channelId, principalId: user("sara") });
}
