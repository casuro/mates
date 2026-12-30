import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { fromJsonSchema, type CallToolResult, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { scopeName } from "../../../convex/lib/mateChannels";
import { mcpUserId } from "./auth";
import { awaitReply, recentChat, sendToMate, type ReplyOutcome } from "./flue";
import { matchMate, type McpMate } from "./mates";
import { PRODUCT_NAME } from "@/lib/site";

// The tools of Casuro's MCP server (docs/mcp-server.md): a person's own
// mates, from Claude Code or any other MCP client. Every tool starts from
// the Clerk user the request's token was verified as, and reaches Convex
// only through convex/mates/mcp.ts, which applies the app's own rules.

/** The longest message a tool call may send, about two pages. */
const MESSAGE_MAX = 8_000;
const CHAT_LIMIT_DEFAULT = 10;
const CHAT_LIMIT_MAX = 30;

export const MCP_INSTRUCTIONS =
  "Mates are the person's own AI assistants, each working on its own computer with the person's logins. " +
  "Use message_mate to hand one a task or a question in plain words, as the person would; the mate replies in its own chat. " +
  "A mate that needs more than a few seconds answers later: call read_mate_chat with the reply_to id you were given. " +
  "pending_approvals lists what the person's mates are waiting on them to approve; answer one only when the person says so. " +
  "A mate also builds and runs the person's web apps: ask it with message_mate, then follow the work with app_status.";

class ToolError extends Error {}

function convex(): ConvexHttpClient {
  return new ConvexHttpClient(process.env.NEXT_PUBLIC_CONVEX_URL!);
}

function secret(): string {
  const value = process.env.FLUE_AGENT_SECRET ?? process.env.BUILDER_SECRET;
  if (!value) throw new Error("FLUE_AGENT_SECRET is not configured");
  return value;
}

function text(body: string, structured?: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: body }], ...(structured ? { structuredContent: structured } : {}) };
}

/**
 * Runs one tool call: who it is for, one log line with how it went (never
 * the message text), and a failure the model can act on rather than a
 * stack trace. A ConvexError or ToolError is said as it is; anything else
 * is logged and reported as a plain failure.
 */
async function call(
  tool: string,
  ctx: ServerContext,
  run: (userId: string) => Promise<CallToolResult>,
): Promise<CallToolResult> {
  const started = Date.now();
  const userId = mcpUserId(ctx.http?.authInfo);
  try {
    const result = await run(userId);
    // eslint-disable-next-line no-console -- the one audit line per tool call (docs/mcp-server.md)
    console.log(`[mcp] ${tool} user=${userId} ok ${Date.now() - started}ms`);
    return result;
  } catch (error) {
    const said = error instanceof ToolError ? error.message : error instanceof ConvexError ? String(error.data) : null;
    // eslint-disable-next-line no-console -- the one audit line per tool call (docs/mcp-server.md)
    console.log(`[mcp] ${tool} user=${userId} ${said ? "refused" : "failed"} ${Date.now() - started}ms`);
    // The name only: Convex's message can repeat the arguments, the server secret and what the person wrote among them.
    // eslint-disable-next-line no-console -- an unexpected failure, for the server log
    if (!said) console.error(`[mcp] ${tool} failed`, error instanceof Error ? error.name : "unknown");
    return { isError: true, content: [{ type: "text", text: said ?? `Something went wrong in ${PRODUCT_NAME}. Try again in a moment.` }] };
  }
}

async function matesOf(userId: string): Promise<McpMate[]> {
  return await convex().query(api.mates.mcp.matesForMcp, { secret: secret(), clerkUserId: userId });
}

async function mateFor(userId: string, mate: string, account?: string): Promise<McpMate> {
  const match = matchMate(await matesOf(userId), mate, account);
  if (!match.ok) throw new ToolError(match.error);
  return match.mate;
}

function replyResult(mate: McpMate, outcome: ReplyOutcome): CallToolResult {
  if (outcome.status === "replied") return text(`${mate.name} replied:\n\n${outcome.text}`, { status: "replied", mate: mate.name, reply: outcome.text });
  if (outcome.status === "working") {
    return text(
      `${mate.name} is still working on it. Call read_mate_chat with mate "${mate.name}" and reply_to "${outcome.messageId}" to get the answer.`,
      { status: "working", mate: mate.name, replyTo: outcome.messageId },
    );
  }
  return { isError: true, content: [{ type: "text", text: `${mate.name}: ${outcome.reason}` }] };
}

function timeLeft(at: number): string {
  const minutes = Math.max(0, Math.round((at - Date.now()) / 60_000));
  return minutes < 60 ? `${minutes} min left` : `${Math.round(minutes / 60)} h left`;
}

/** An app's standing in one line. */
function appLine(app: {
  status: string;
  visibility: string;
  url: string | null;
  builder: string;
  built: boolean;
  publishedVersion: number | null;
  unpublishedChanges: boolean;
}): string {
  const standing =
    app.publishedVersion === null
      ? app.built
        ? "built, not published"
        : "not built yet"
      : `${app.status}, ${app.visibility}, version ${app.publishedVersion}${app.unpublishedChanges ? ", with unpublished changes" : ""}`;
  return [standing, ...(app.builder === "idle" ? [] : [app.builder === "being set up" ? "being set up" : "being worked on now"]), ...(app.url ? [app.url] : [])].join("; ");
}

const mateArgs = {
  mate: { type: "string", minLength: 1, description: 'The mate\'s name as the person calls it, e.g. "Chief of Staff", or its id.' },
  account: { type: "string", description: "The account the mate is in, only when two mates share a name." },
} as const;

export function registerMateTools(server: McpServer): void {
  server.registerTool(
    "list_mates",
    {
      title: "List mates",
      description: "The person's own Mates in every account they belong to: name, account, what each is for, and when it was last talked to.",
      inputSchema: fromJsonSchema<Record<string, never>>({ type: "object", properties: {}, additionalProperties: false }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (_args, ctx) =>
      call("list_mates", ctx, async (userId) => {
        const mates = await matesOf(userId);
        if (mates.length === 0) return text(`You have no mates yet. Make one in ${PRODUCT_NAME} first.`, { mates: [] });
        const lines = mates.map((m) => {
          const last = m.lastMessageAt ? `last talked to ${new Date(m.lastMessageAt).toISOString()}` : "never talked to";
          return `- ${m.name} (${m.accountName})${m.about ? `: ${m.about}` : ""} [${last}]`;
        });
        return text(`${mates.length === 1 ? "1 mate" : `${mates.length} mates`}:\n${lines.join("\n")}`, { mates });
      }),
  );

  server.registerTool(
    "message_mate",
    {
      title: "Message a mate",
      description:
        "Send one of the person's mates a message in its 1:1 chat, as the person, and wait up to 20 seconds for the reply. " +
        `A longer task returns a reply_to id for read_mate_chat. The message shows in the mate's chat in ${PRODUCT_NAME} and uses the person's credits.`,
      inputSchema: fromJsonSchema<{ mate: string; message: string; account?: string }>({
        type: "object",
        properties: {
          ...mateArgs,
          message: { type: "string", minLength: 1, maxLength: MESSAGE_MAX, description: "What to say to the mate, in plain words." },
        },
        required: ["mate", "message"],
        additionalProperties: false,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (args, ctx) =>
      call("message_mate", ctx, async (userId) => {
        const mate = await mateFor(userId, args.mate, args.account);
        const target = await convex().query(api.mates.mcp.sendTargetForMcp, {
          secret: secret(),
          clerkUserId: userId,
          mateId: mate.mateId as Id<"mates">,
        });
        if (!target) throw new ToolError(`${mate.name} is not reachable.`);
        if (target.blocked) throw new ToolError(`${mate.name} cannot take messages: ${target.blocked}.`);
        const messageId = await sendToMate(mate.mateId, args.message.trim(), target.seed);
        return replyResult(mate, await awaitReply(mate.mateId, messageId));
      }),
  );

  server.registerTool(
    "read_mate_chat",
    {
      title: "Read a mate's chat",
      description:
        "With reply_to: wait up to 20 seconds for the reply to a message message_mate sent. " +
        "Without it: the newest messages of the mate's 1:1 chat, oldest first, and whether the mate is working on something.",
      inputSchema: fromJsonSchema<{ mate: string; account?: string; reply_to?: string; limit?: number }>({
        type: "object",
        properties: {
          ...mateArgs,
          reply_to: { type: "string", minLength: 1, description: "The id message_mate returned for a reply still on its way." },
          limit: { type: "integer", minimum: 1, maximum: CHAT_LIMIT_MAX, description: `How many messages to read (default ${CHAT_LIMIT_DEFAULT}).` },
        },
        required: ["mate"],
        additionalProperties: false,
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, ctx) =>
      call("read_mate_chat", ctx, async (userId) => {
        const mate = await mateFor(userId, args.mate, args.account);
        if (args.reply_to) return replyResult(mate, await awaitReply(mate.mateId, args.reply_to));
        const { lines, working } = await recentChat(mate.mateId, args.limit ?? CHAT_LIMIT_DEFAULT);
        const body = lines.length
          ? lines.map((l) => `[${l.at ?? "now"}] ${l.from === "you" ? "You" : mate.name}: ${l.text}`).join("\n\n")
          : "No messages yet.";
        return text(`${body}${working ? `\n\n${mate.name} is working on something right now.` : ""}`, { mate: mate.name, working, messages: lines });
      }),
  );

  server.registerTool(
    "list_apps",
    {
      title: "List apps",
      description:
        "The web apps the person's mates built or can manage: name, account, address, whether each is published, and what is happening to it. To build or change one, ask a mate with message_mate.",
      inputSchema: fromJsonSchema<Record<string, never>>({ type: "object", properties: {}, additionalProperties: false }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (_args, ctx) =>
      call("list_apps", ctx, async (userId) => {
        const apps = await convex().query(api.mates.mcp.appsForMcp, { secret: secret(), clerkUserId: userId });
        if (apps.length === 0) return text("You have no apps yet. Ask a mate to build one with message_mate.", { apps: [] });
        const lines = apps.map((a) => `- ${a.name} (${a.accountName}): ${appLine(a)}`);
        return text(`${apps.length === 1 ? "1 app" : `${apps.length} apps`}:\n${lines.join("\n")}`, { apps });
      }),
  );

  server.registerTool(
    "app_status",
    {
      title: "App status",
      description:
        "Where one of the person's apps stands: whether it is being built, published or failing, its address, the keys it is missing and its latest changes. Read this to follow work a mate was asked for.",
      inputSchema: fromJsonSchema<{ app: string }>({
        type: "object",
        properties: { app: { type: "string", minLength: 1, description: "The app's name, or its id from list_apps." } },
        required: ["app"],
        additionalProperties: false,
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, ctx) =>
      call("app_status", ctx, async (userId) => {
        const app = await convex().query(api.mates.mcp.appStatusForMcp, { secret: secret(), clerkUserId: userId, app: args.app });
        const lines = [
          `${app.name}: ${appLine(app)}`,
          ...(app.setupError ? [`Setup failed: ${app.setupError}`] : []),
          ...(app.lastPublish?.error ? [`Publishing version ${app.lastPublish.version} failed: ${app.lastPublish.error}`] : []),
          ...(app.missingKeys.length ? [`Missing keys, added on the app's Secrets page in ${PRODUCT_NAME}: ${app.missingKeys.join(", ")}`] : []),
          ...(app.latestChanges.length ? ["Latest changes:", ...app.latestChanges.map((c) => `- [${c.at}] ${c.what}`)] : []),
        ];
        return text(lines.join("\n"), { app });
      }),
  );

  server.registerTool(
    "pending_approvals",
    {
      title: "Pending approvals",
      description:
        "What the person's mates are waiting on them to approve: someone asked a mate, in a channel, to share more of the person's data than its sharing level allows, or a mate wants to send a task to an outside agent. Newest first.",
      inputSchema: fromJsonSchema<Record<string, never>>({ type: "object", properties: {}, additionalProperties: false }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (_args, ctx) =>
      call("pending_approvals", ctx, async (userId) => {
        const pending = await convex().query(api.mates.mcp.pendingApprovalsForMcp, { secret: secret(), clerkUserId: userId });
        if (pending.length === 0) return text("Nothing is waiting on you.", { approvals: [] });
        const lines = pending.map((r) => {
          if (r.outsideAgent) {
            return `- ${r.approvalId}: ${r.mateName || "your mate"} asks to send a task to the outside agent ${r.outsideAgent} (${r.accountName}), ${timeLeft(r.expiresAt)}.\n  All of what would be sent: ${r.detail}`;
          }
          const where = r.channelType === "direct" ? "a direct channel" : r.channelName ? `#${r.channelName}` : "a channel";
          return (
            `- ${r.approvalId}: ${r.requesterName} asks ${r.mateName || "your mate"} to share your ${scopeName(r.scope)} (${r.level === "full" ? "full details" : "a summary"}) ` +
            `in ${where} (${r.accountName}), ${timeLeft(r.expiresAt)}.\n  ${r.mateName || "The mate"} would share: ${r.detail}`
          );
        });
        const approvals = pending.map((r) => ({
          approvalId: r.approvalId,
          mate: r.mateName,
          requester: r.requesterName,
          scope: scopeName(r.scope),
          level: r.level,
          channel: r.channelName,
          outsideAgent: r.outsideAgent,
          account: r.accountName,
          detail: r.detail,
          expiresAt: new Date(r.expiresAt).toISOString(),
        }));
        return text(`${pending.length === 1 ? "1 request" : `${pending.length} requests`} waiting on you:\n${lines.join("\n")}`, { approvals });
      }),
  );

  server.registerTool(
    "answer_approval",
    {
      title: "Answer an approval",
      description:
        "Approve or decline one request from pending_approvals, only when the person has said which. Approving lets the mate share that data with that person in that channel for a day, or sends that task to the outside agent once; either answer tells the mate to carry on.",
      inputSchema: fromJsonSchema<{ approval: string; decision: "approve" | "decline" }>({
        type: "object",
        properties: {
          approval: { type: "string", minLength: 1, description: "The request's id from pending_approvals." },
          decision: { type: "string", enum: ["approve", "decline"] },
        },
        required: ["approval", "decision"],
        additionalProperties: false,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    (args, ctx) =>
      call("answer_approval", ctx, async (userId) => {
        await convex().mutation(api.mates.mcp.decideForMcp, {
          secret: secret(),
          clerkUserId: userId,
          approvalId: args.approval,
          decision: args.decision === "approve" ? "approved" : "denied",
        });
        return text(args.decision === "approve" ? "Approved. The mate carries on." : "Declined. The mate is told.", {
          decision: args.decision,
        });
      }),
  );
}
