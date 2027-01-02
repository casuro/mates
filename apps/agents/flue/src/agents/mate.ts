"use agent";

import {
  defineTool,
  useAgentFinish,
  useAgentStart,
  useDelivery,
  useInitialData,
  useModel,
  usePersistentState,
  useResponseFinish,
  useResponseStart,
  useSandbox,
  useMcpConnection,
  useSkill,
  useSubagent,
  useTool,
} from "@flue/runtime";
import { HELPER, lockedPrompt, matePrompt } from "../prompts/mate";
import { joinsRunningReply, useJoinedDeliveries } from "../joined-deliveries";
import { readMacChat, useMacChat } from "../mac-chat";
import { ON_MAC_TOO, macFileTools, noteSentFrom, useMacComputer } from "../mac-computer";
import type { AgentProps, DeliveredMessage } from "@flue/runtime";
import { anyApi } from "convex/server";
import * as v from "valibot";
import { convexClient, glueSecret } from "../glue";
import { openRouterModel } from "../models";
import { registerOpenRouterModels, type RegistryModelSpec } from "../providers";
import {
  FIND_TOOLS,
  SHARED_SLACK_REFUSAL,
  coreToolsFetch,
  callMcpTool,
  checkArgs,
  describeFound,
  describeNoMatch,
  findTools,
  isDiscoverable,
  listedMcpTools,
  mountedName,
  refusePluginCalls,
} from "../mate-tools";
import { appTools, type PendingDelete } from "../app-tools";
import { boardTools } from "../board-tools";
import { lessonTools } from "../lesson-tools";
import { shareTools } from "../share-tools";
import { PLUGIN_SKILLS, type PluginSkillId } from "../skills";
import { e2b } from "../sandboxes/e2b";
import { connectDesktop, liveDesktop, noteActivity, pauseWorkspace } from "../sandboxes/desktop";
import { BLOCKED_HINT, BOT_CHECK_HINT } from "../sandboxes/bot-check";
import {
  DEFAULT_HOME,
  browserAct,
  ensureMateView,
  mirrorShell,
  type BrowserOp,
  type IdentityStore,
  type StoredHome,
} from "../sandboxes/browser";
import { isRelaying, postTelegramMessage, postTelegramScreenshot } from "../channels/telegram";
import { callReportTask, phoneCall, recentCalls } from "../channels/phone";
import { PHONE_CALL_SIGNAL, phoneTurnPin, type PhoneRequest } from "../phone-protocol";
import { compactionWithin } from "../providers";

// A mate's conversation is one thread for its whole life, so without a
// budget every turn carries everything ever said: 340k tokens measured on
// one mate, where a day's refusals outweigh the instructions and each turn
// costs a dollar before it starts. The same budget the builders keep.
const MATE_CONTEXT_BUDGET = 160_000;
import { fromSharedSlack, isRelaying as isRelayingToSlack, slackReadMessages, slackReadThread, slackSendMessage, slackShareScreenshot } from "../channels/slack";
import type { RoutingCandidate } from "../router";
import { forgetRoute, routeTurn } from "../routing";
import { liveReply } from "../observer";
import { watchForPush } from "../channels/push";
import { preparedTurns } from "../prepared-turns";
import type { Approval } from "../mate-approval";
import { holdSite, pageUrl, releaseSites, siteOf } from "../sandboxes/site-lease";
import { RESEARCH_TOOLS, webBudget, webTools, type WebBudget, type WebCall } from "../web-tools";
import { imageBudget, imageTools, type ImageBudget, type ImageCall } from "../image-tools";
import { noteDrawingModels } from "../drawn-images";
import {
  CATCH_UP_MAX,
  AUDIENCE_REFUSAL,
  CATCH_UP_SIGNAL,
  catchUpOf,
  channelPrompt,
  channelTools,
  conversationOf,
  isChannelConversationId,
  openerTools,
  type OutsideAgent,
  openingBudget,
  reportsBack,
  type Conversation,
  UNPOSTED_SIGNAL,
  REQUEST_OUTCOME_TOOLS,
  REQUEST_REMINDER,
  REQUEST_REMINDER_SIGNAL,
  wakeForTurn,
  wakeContextOf,
  type WakeContext,
  type Page,
} from "../mate-channel";
import { PRODUCT_NAME } from "../instance";

// A mate: one of a person's assistants (convex/mates/). Its 1:1
// conversation, the one its owner talks in, has the mates._id as its id.
// It works on the owner's desktop (sandboxes/desktop.ts): Flue's shell and
// file tools over the sandbox, plus the browser tools below, which drive
// the desktop's browser as text (sandboxes/browser.ts). The owner watches
// the desktop stream beside the chat and can take the mouse, which is how
// the mate gets logged into anything.
//
// The same agent runs a mate in a channel too:
// `ch:<channelId>:ag:<mateId>`, one conversation per (channel, mate), with
// the mate and the channel read from the initialData Convex recorded and
// only the channel's own tools (../mate-channel.ts). Which of the two
// an instance is decides everything it mounts; see Mate below.

type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high";

interface MateSeed {
  mateId: string;
  name: string;
  instructions: string;
  model: string;
  thinkingLevel: ThinkingLevel;
  /** What it may do without asking its owner first (../mate-approval.ts). Absent is "ask". */
  approval?: Approval;
  timezone: string;
  owner: { name: string; email: string };
  /** Added from a link and not allowed by its owner yet (convex/mates/locked.ts): it only talks. */
  locked?: boolean;
  /** Its instructions are somebody else's words (convex/schema.ts mates.jobFromLink). */
  fromLink?: boolean;
  /** Null while it is locked. */
  workspace: { key: string; sandboxId: string | null } | null;
  /** Plugins the owner added that a skill backs (../skills). */
  plugins?: string[];
  /** Remote MCP servers the owner signed in to (convex/mates/pluginConnections.ts). */
  mcp?: { pluginId: string; name: string; url: string }[];
  /** The organization has Apps, so the mate builds and runs them (../app-tools.ts). */
  buildsApps?: boolean;
  /** The organization's skills for mates (convex/skills.ts): catalogued now, read on activation. */
  skills?: { name: string; description: string; instructions: string }[];
  /** Every model the mate may run on, as the registry describes each (providers.ts). */
  models?: RegistryModelSpec[];
  /** The picture models the account has on, the usual one first (convex/lib/ai/imageModel.ts imageModelsFor). */
  imageModels?: { id: string; label: string }[];
  /** Present when the mate is set to the router (convex/lib/ai/routing.ts). */
  routing?: { candidates: RoutingCandidate[] };
  /** The Telegram chat the owner linked, if any (convex/mates/telegram.ts). */
  telegram?: { chatId: number } | null;
  /** The organization routes channel messages by requests: ask_person and reply_to_request are here. */
  requests?: boolean;
  /** The owner's outside agents that are on, and whether a task wakes each (convex/mates/outsideRing.ts): ask_outside_agent is here. */
  outsideAgents?: OutsideAgent[];
  /** Products the owner signed in to directly, as plugin ids ("slack"); each has its own tools in ../channels. */
  apps?: string[];
  /** The mate's phone line (convex/mates/phone.ts): its number, and the owner's verified phone. */
  phone?: { number: string; ownerNumber: string | null } | null;
}

export { HELPER };

export const MATE_FALLBACK_MODEL = "anthropic/claude-sonnet-4.6";

const loadMate = async (mateId: string) =>
  (await convexClient().query(anyApi.mates.index.getForAgent, { mateId, secret: glueSecret() })) as MateSeed;

// Each mate's settings, and for one on the router this message's model,
// as the latest send was prepared with (../prepared-turns.ts).
// A turn's searches and page reads, the mate's and its helpers' together
// (../web-tools.ts webBudget), by mate. In memory: a restart mid-turn
// starts the count again, which only ever gives that turn more room.
const webBudgets = new Map<string, WebBudget>();
function webBudgetOf(id: string): WebBudget {
  let budget = webBudgets.get(id);
  if (!budget) {
    budget = webBudget();
    webBudgets.set(id, budget);
  }
  return budget;
}

// A turn's pictures (../image-tools.ts imageBudget), by mate, kept the same way.
const imageBudgets = new Map<string, ImageBudget>();
function imageBudgetOf(id: string): ImageBudget {
  let budget = imageBudgets.get(id);
  if (!budget) {
    budget = imageBudget();
    imageBudgets.set(id, budget);
  }
  return budget;
}

const preparedMates = preparedTurns<{ seed: MateSeed; routed?: string; phone?: PhoneRequest["pin"] }>();

/**
 * Called with every message for a mate before it is admitted (the HTTP
 * send, Telegram, Slack): loads the mate's current settings and, for a
 * mate on the router, decides this message's model (../router.ts), so the
 * render that fixes the turn's model has both. Never throws: a mate that
 * could not be loaded runs on its stored settings.
 */
export async function prepareMateTurn(instanceId: string, message: DeliveredMessage, sent?: unknown): Promise<void> {
  // A channel conversation's mate is named by the initialData Convex sends
  // with every wake (convex/mates/channelWake.ts), never by its id, which
  // only has to agree. Any other id is a 1:1, and is the mate.
  const inChannel = isChannelConversationId(instanceId);
  const conversation: Conversation = inChannel
    ? conversationOf(instanceId, (sent as { initialData?: unknown } | null)?.initialData)
    : { kind: "one_to_one", mateId: instanceId };
  if (conversation.kind === "invalid") return;
  const mateId = conversation.mateId;
  if (!inChannel) noteSentFrom(mateId, message, sent);
  const seed = await loadMate(mateId).catch((error: unknown) => {
    console.warn(`[mate] ${mateId} could not be loaded before its turn: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  });
  if (!seed) return;
  if (!inChannel) watchForPush(mateId);
  // A message from the owner, on any channel, is the owner being here: the
  // mate goes by it when deciding whether to ring them about a call.
  if (message.kind === "user" && !inChannel) {
    void convexClient()
      .mutation(anyApi.mates.index.ownerSeenForAgent, { mateId, secret: glueSecret() })
      .catch(() => undefined);
  }
  // Before anything resolves a model against the provider: a model the
  // owner enabled from the registry is unknown to it until this.
  registerOpenRouterModels(seed.models ?? []);
  // A model that draws pictures in its own reply is asked for them from here on.
  noteDrawingModels(seed.models ?? []);
  // Not for a message that will join a reply under way: the model is fixed
  // for the whole reply, so asking would cost a call and change nothing.
  const candidates = seed.routing?.candidates;
  // The owner's words from the phone (apps/agents/phone, mate-link.ts) carry a marker
  // trusted code reads here, so the turn's prompt can drop the rule about
  // confirming before acting: the call, with their PIN, is the go-ahead.
  // Without one the rule stays.
  const phone = message.kind === "user" ? phoneTurnPin(message.body) : null;
  // Every turn, the owner on the phone included, runs on what the mate's
  // own setting picks. A call report is shown to the router as the work it
  // asks for rather than as its JSON, so the router can judge it.
  const task = message.kind === "signal" && message.type === PHONE_CALL_SIGNAL ? callReportTask(message.body) : message.body;
  const routed =
    candidates?.length && !liveReply(instanceId)
      ? await routeTurn({
          instanceId,
          agent: "mate",
          task,
          candidates,
          hasImages: message.kind === "user" && (message.attachments?.length ?? 0) > 0,
        })
      : undefined;
  if (!candidates?.length) forgetRoute(instanceId);
  preparedMates.set(instanceId, { seed, ...(routed ? { routed } : {}), ...(phone && !inChannel ? { phone } : {}) });
}

const REPLACED_MESSAGE =
  "The desktop had expired and could not be resumed, so a fresh one was started. Files and logins on the old one are gone: " +
  "tell the owner, and ask them to log in again on your screen where a site needs it.";

const NEW_COMPUTER =
  "Your computer was gone, so this is a new one. Files that were only on the old one are lost, and a website may ask for a login again: " +
  "tell the owner so, plainly, before you go on.";
/** The mates, by id, whose computer was replaced and who have not been told. */
const toTell = new Set<string>();
const newComputer = (id: string) => (toTell.delete(id) ? NEW_COMPUTER : undefined);

const refArg = v.pipe(v.string(), v.minLength(1));

// The site each mate's page is on, by mate id: what its next browser
// action takes the lease on (../sandboxes/site-lease.ts).
const onSite = new Map<string, string>();

/** One line the model can read and reckon with: the owner's local date, time, zone and UTC offset. */
export function ownerClock(timeZone: string, now = new Date()): string {
  let zone = timeZone;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone, weekday: "long", year: "numeric", month: "long", day: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "longOffset",
    }).formatToParts(now);
  } catch {
    zone = "UTC";
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC", weekday: "long", year: "numeric", month: "long", day: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "longOffset",
    }).formatToParts(now);
  }
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const offset = get("timeZoneName").replace(/^GMT$/, "GMT+00:00");
  return `${get("weekday")}, ${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")} (${zone}, UTC${offset.replace(/^GMT/, "")})`;
}

/**
 * One agent, two kinds of conversation, told apart once per render by the
 * instance's id and recorded initialData (../mate-channel.ts
 * conversationOf). An instance never changes kind, so each always renders
 * the same hooks. A 1:1 is exactly what it was before channels existed.
 */
export function Mate(props: AgentProps) {
  const conversation = conversationOf(props.id, useInitialData<unknown>());
  return conversation.kind === "one_to_one" ? OneToOneMate(props) : ChannelMate(props, conversation);
}

/**
 * A mate in a channel: the channel's tools and the policy-checked
 * data tools, and nothing of its owner's own: no plugins, no find_tools or
 * call_tool, no computer or browser, no web, no routines, no phone, no
 * Telegram or Slack, no skills. The mate is the one initialData names;
 * who asked comes from the wake in front of the model.
 */
/** The tools that put something in front of the channel, or of the owner: a turn that used one said its piece. */
const CHANNEL_SPEAKING_TOOLS = new Set(["post_to_channel", "report_back", "request_owner_approval"]);

function ChannelMate({ id }: AgentProps, conversation: Exclude<Conversation, { kind: "one_to_one" }>) {
  const seeded = useInitialData<MateSeed | undefined>();
  const [stored, setSeed] = usePersistentState<MateSeed | null>("seed", seeded ?? null);
  const [routed, setRouted] = usePersistentState<string | null>("routedModel", null);
  const prepared = preparedMates.get(id);
  const seed = prepared?.seed ?? stored;
  const mateId = conversation.kind === "channel" ? conversation.mateId : null;

  // The mate's settings, fresh for each wake (prepareMateTurn), loaded by
  // the id initialData named: its name, instructions and model follow the
  // owner's edits; its plugins and accounts never enter here.
  useAgentStart(async ({ log }) => {
    if (prepared) {
      setSeed(prepared.seed);
      if (prepared.routed) setRouted(prepared.routed);
    } else if (mateId) {
      try {
        const next = await loadMate(mateId);
        registerOpenRouterModels(next.models ?? []);
        setSeed(next);
      } catch (error) {
        log.warn("Could not load the mate; keeping the last known settings", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });

  const routing = seed?.routing;
  const model = routing ? (prepared?.routed ?? routed ?? MATE_FALLBACK_MODEL) : (seed?.model ?? MATE_FALLBACK_MODEL);
  const thinkingLevel = routing ? "off" : (seed?.thinkingLevel ?? "low");
  registerOpenRouterModels(seed?.models ?? []);
  useModel(openRouterModel(model), {
    thinkingLevel,
    compaction: compactionWithin(openRouterModel(model), MATE_CONTEXT_BUDGET, 30_000),
  });
  useResponseFinish(() => {
    const ran = liveReply(id)?.model ?? model;
    preparedMates.settle(id, prepared);
    return { mateModel: ran };
  });

  // A channel hears only what is posted to it: a reply written as plain
  // text reaches no one, and the person who asked waits on a mate that
  // looks busy. A turn that would end without posting is sent back once to
  // post (or to post nothing, if there is nothing to say); the reminder is
  // remembered durably, so it is never sent twice for one message.
  const [reminded, setReminded] = usePersistentState("remindedToPost", false);
  useAgentStart(() => setReminded(false));

  const delivery = useDelivery();

  // The wake this turn answers (mate-channel.ts wakeForTurn): held in
  // durable state from the delivery that started the turn, because the
  // delivery itself moves on to the catch-up once the model has read it.
  const [heldWake, setHeldWake] = usePersistentState<WakeContext | null>("wake", null);
  useAgentStart(() => {
    if (conversation.kind !== "channel") return;
    const { channelId } = conversation.channel;
    setHeldWake((prev) => wakeForTurn(delivery, channelId, prev));
  });

  useAgentFinish(({ response, append }) => {
    if (reminded || conversation.kind !== "channel") return;
    // A request turn is held to its outcome above, not to a post.
    if (wakeForTurn(delivery, conversation.channel.channelId, heldWake)?.requestId) return;
    if (response.toolCalls.some((call) => CHANNEL_SPEAKING_TOOLS.has(call.tool))) return;
    setReminded(true);
    append({
      kind: "signal",
      type: UNPOSTED_SIGNAL,
      attributes: conversation.kind === "channel" ? { channelId: conversation.channel.channelId } : {},
      body: "You ended without posting, so no one saw your reply: there is no private reply in a channel, not even to whoever asked. Post your answer now with post_to_channel. End without posting only if the message needed no answer at all.",
    });
  });

  // A request turn must close its request:
  // Convex says whether it did. Still open and not yet
  // reminded, the mate is reminded once; still open after that, the request
  // fails and whoever asked is told. Waiting on someone is an outcome.
  const [requestReminded, setRequestReminded] = usePersistentState<string | null>("requestReminded", null);
  // A new wake for a request (not the reminder itself) is a new turn of it: it gets its own reminder.
  useAgentStart(() => {
    if (conversation.kind === "channel" && wakeContextOf(delivery, conversation.channel.channelId)?.requestId) setRequestReminded(null);
  });
  useAgentFinish(async ({ response, append, log }) => {
    if (conversation.kind !== "channel") return;
    const requestId = wakeForTurn(delivery, conversation.channel.channelId, heldWake)?.requestId;
    if (!requestId) return;
    if (response.toolCalls.some((call) => REQUEST_OUTCOME_TOOLS.has(call.tool))) return;
    const args = { secret: glueSecret(), mateId: conversation.mateId, requestId };
    try {
      const now = (await convexClient().query(anyApi.mates.requests.stateForAgent, args)) as { state: string } | null;
      if (!now || (now.state !== "submitted" && now.state !== "working")) return;
      if (requestReminded !== requestId) {
        setRequestReminded(requestId);
        append({ kind: "signal", type: REQUEST_REMINDER_SIGNAL, attributes: { channelId: conversation.channel.channelId }, body: REQUEST_REMINDER });
        return;
      }
      await convexClient().mutation(anyApi.mates.requests.failNoOutcomeForAgent, args);
    } catch (error) {
      log.warn("Could not check the request's outcome; its timer will close it", { error: error instanceof Error ? error.message : String(error) });
    }
  });

  // What the mate knows here:
  // the channel's events are the truth, and this conversation
  // is kept a complete projection of them by a cursor. Before the model
  // reads a wake, everything past the cursor (less the waking event, which
  // is the delivery) is appended as one signal and the cursor moves on;
  // Flue commits both together, so the cursor never passes an event the
  // model did not get. A catch-up that fails leaves the cursor where it
  // was and the wake goes on: the mate still has read_channel.
  const [seenSeq, setSeenSeq] = usePersistentState<number>("seenSeq", 0);
  useAgentStart(async ({ append, log }) => {
    if (conversation.kind !== "channel") return;
    const { channel } = conversation;
    const wakeSeq = delivery.kind === "signal" ? Number(delivery.attributes?.seq) : NaN;
    try {
      const page = (await convexClient().query(anyApi.mates.channelAgents.readForAgent, {
        secret: glueSecret(),
        mateId: conversation.mateId,
        channelId: channel.channelId,
        after: seenSeq,
        limit: CATCH_UP_MAX,
      })) as Page;
      const catchUp = catchUpOf(page, seenSeq, Number.isInteger(wakeSeq) ? wakeSeq : null);
      if (catchUp.body) {
        append({ kind: "signal", type: CATCH_UP_SIGNAL, body: catchUp.body, attributes: { channelId: channel.channelId, upToSeq: String(catchUp.seenSeq) } });
      }
      if (catchUp.seenSeq > seenSeq) setSeenSeq((prev) => Math.max(prev, catchUp.seenSeq));
    } catch (error) {
      log.warn("Could not catch the mate up on the channel; it has read_channel", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  if (conversation.kind === "invalid") {
    console.warn(`[mate] ${id} is not a channel conversation Convex opened (${conversation.reason}); it runs with no tools`);
    return `This conversation was not opened by ${PRODUCT_NAME}. Reply with one line saying so, and do nothing else.`;
  }
  const owner = seed?.owner.name ?? "your owner";
  const timezone = seed?.timezone ?? "UTC";
  const { channel } = conversation;

  const tools = channelTools({
    convex: convexClient,
    secret: glueSecret,
    mateId: conversation.mateId,
    channel,
    wake: () => wakeForTurn(delivery, channel.channelId, heldWake),
    ownerName: owner,
    timezone,
  });
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, one per channel tool on purpose
  for (const tool of tools) useTool(tool);

  // The audience rule: a channel of the
  // owner and their own mates alone holds the owner's plugins too, as the
  // 1:1 does; anyone else in it and only the gateway is here. The wake
  // says which (Convex computes it from the members then), and the render
  // that starts the turn fixes the plugins' connections for the whole
  // turn, so a member joining mid-turn is caught at the call: every
  // call_tool and every mounted plugin tool asks Convex for the audience
  // now, and is refused once it is no longer the owner's.
  const wake = wakeForTurn(delivery, channel.channelId, heldWake);
  const ownersOnly = wake?.audience === "owner";
  const audienceNow = async (): Promise<string | null> => {
    const audience = (await convexClient().query(anyApi.mates.channelAgents.audienceForAgent, {
      secret: glueSecret(),
      mateId: conversation.mateId,
      channelId: channel.channelId,
    })) as string;
    return audience === "owner" ? null : AUDIENCE_REFUSAL;
  };
  refusePluginCalls(id, ownersOnly ? audienceNow : null);
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue hooks, after the invalid-conversation return on purpose, as the channel tools above
  usePluginTools({
    conversationId: id,
    mateId: conversation.mateId,
    servers: ownersOnly ? (seed?.mcp ?? []) : [],
    ownerName: owner,
    guard: audienceNow,
  });

  return channelPrompt({
    name: seed?.name ?? "a mate",
    owner,
    instructions: seed?.instructions ?? "",
    fromLink: seed?.fromLink,
    ownersOnly,
    request: Boolean(wake?.requestId),
    reportsBack: reportsBack(conversation.mateId, channel),
    today: new Date().toLocaleDateString("en-US", { timeZone: timezone, weekday: "long", year: "numeric", month: "long", day: "numeric" }),
    timezone,
  });
}

/**
 * The owner's plugins as tools, for a conversation that may hold them: one
 * remote MCP server per plugin the owner signed in to, its core tools
 * mounted as mcp__<plugin>__<tool>, and find_tools and call_tool for the
 * rest. The 1:1 conversation holds them unless the
 * turn is narrowed; a channel conversation only while the channel is the
 * owner's own (the audience rule), and
 * `guard` refuses a call_tool once that stops being so mid-turn.
 */
function usePluginTools({
  conversationId: id,
  mateId,
  servers,
  ownerName,
  guard,
}: {
  conversationId: string;
  mateId: string;
  servers: { pluginId: string; name: string; url: string }[];
  ownerName: string;
  guard?: () => Promise<string | null>;
}): void {
  // One remote MCP server per plugin the owner signed in to: its tools
  // mount as mcp__<plugin>__<tool>. The token is fetched from Convex on
  // every request (never kept here), refreshed there when it is about to
  // expire. Optional, so a server that is down or a sign-in that lapsed
  // costs this turn its tools, not the whole turn. Only the plugin's core
  // tools mount (../mate-tools.ts): whole servers passed the 128 tools
  // OpenAI's models take. The rest are reached through find_tools and
  // call_tool below.
  const pluginToken = (pluginId: string) => async () =>
    (await convexClient().action(anyApi.mates.pluginConnections.tokenForAgent, {
      mateId,
      pluginId,
      secret: glueSecret(),
    })) as string;
  // Flue reads these once per turn, at its start: a turn that narrows
  // after it began keeps its plugins' core tools mounted until it ends,
  // and their calls are refused in coreToolsFetch (refusePluginCalls above).
  for (const server of servers) {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue connection, one per server on purpose
    useMcpConnection({
      name: server.pluginId,
      url: server.url,
      optional: true,
      fetch: coreToolsFetch(id, server.pluginId),
      auth: pluginToken(server.pluginId),
    });
  }

  // The rest of a plugin's tools, found when a task needs one and run
  // through call_tool, so the tools the model is sent never change and a
  // discovery costs no prompt cache. call_tool also
  // takes a tool's mcp__ name, which is what a model that skipped the
  // search tends to send.
  const connected = servers;
  const connectedNames = connected.map((s) => s.name).join(", ");
  // Declared only when something is connected; Flue allows tools to come
  // and go between renders, which the React hook rule does not know.
  if (connected.length > 0) {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
    useTool({
      name: FIND_TOOLS,
      description:
        `Search every tool of ${connectedNames}, the integrations ${ownerName} connected: only their everyday tools are loaded, and many more can be found here (teamspaces, people, backlinks, favorites, calendars, folders, brand kits, presenter notes, and so on). ` +
        `Say what you want to do in a few words ("list teamspaces", "list brand kits"), or give a tool's name. When no loaded tool does exactly what is asked, search here first rather than making do with a close one or saying it cannot be done.`,
      input: v.object({ query: v.pipe(v.string(), v.minLength(2)) }),
      async run({ data }) {
        const listed = listedMcpTools(id);
        const results = findTools(listed, data.query, { exclude: (name) => !isDiscoverable(name) });
        console.log(`[find-tools] ${id} "${data.query}" -> ${results.map((r) => r.name).join(", ") || "nothing"}`);
        if (results.length === 0) return { output: describeNoMatch(listed, data.query) };
        return { output: describeFound(results) };
      },
    });
  }

  if (connected.length > 0) {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
    useTool({
      name: "call_tool",
      description:
        `Run a tool of ${connectedNames} that find_tools found: the plugin, the tool's name (e.g. plugin "notion", name "notion-get-teams") and its arguments. ` +
        "Arguments that do not fit the tool's input schema come back as an error with the schema.",
      input: v.object({
        plugin: v.pipe(v.string(), v.minLength(1)),
        name: v.pipe(v.string(), v.minLength(1)),
        args: v.optional(v.record(v.string(), v.unknown())),
      }),
      async run({ data }) {
        const refused = guard ? await guard() : null;
        if (refused) return { output: refused };
        const server = connected.find((s) => s.pluginId === data.plugin || s.name.toLowerCase() === data.plugin.toLowerCase());
        if (!server) return { output: `No integration "${data.plugin}" is connected. Connected: ${connected.map((s) => s.pluginId).join(", ")}.` };
        const tool = listedMcpTools(id)
          .get(server.pluginId)
          ?.find((t) => t.name === data.name || mountedName(server.pluginId, t.name) === data.name);
        if (!tool) return { output: `${server.name} has no tool "${data.name}". Search with find_tools for the right name.` };
        const checked = checkArgs(tool, data.args);
        if (!checked.ok) throw new Error(checked.error);
        console.log(`[call-tool] ${id} ${server.pluginId} ${tool.name}`);
        return { output: await callMcpTool(id, server, pluginToken(server.pluginId), tool.name, checked.args) };
      },
    });
  }

}

function OneToOneMate({ id }: AgentProps) {
  const seeded = useInitialData<MateSeed | undefined>();
  const [stored, setSeed] = usePersistentState<MateSeed | null>("seed", seeded ?? null);
  // The model a turn on the router was routed to, persisted so a resumed
  // attempt runs on the same model it started on rather than re-deciding
  // mid-conversation.
  const [routed, setRouted] = usePersistentState<string | null>("routedModel", null);
  // A message sent while the mate works joins its running reply; the chat
  // shows it where the mate read it.
  useJoinedDeliveries(id);

  // The settings and route this message was prepared with (prepareMateTurn,
  // below), preferred over the stored copy: useModel takes its value from
  // the render that starts the submission, before any hook has run.
  const prepared = preparedMates.get(id);
  const seed = prepared?.seed ?? stored;

  // Settings are edited in Casuro's dialog. The ones prepared for this
  // message are kept, so a resumed attempt renders with them. A delivery
  // nothing prepared (one replayed after a restart) re-reads them here,
  // which reaches this turn's instructions and tools but not its model.
  useAgentStart(async ({ log }) => {
    if (prepared) {
      setSeed(prepared.seed);
      if (prepared.routed) setRouted(prepared.routed);
    } else {
      try {
        const next = await loadMate(id);
        registerOpenRouterModels(next.models ?? []);
        setSeed(next);
      } catch (error) {
        log.warn("Could not load the mate; keeping the last known settings", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    void convexClient()
      .mutation(anyApi.mates.index.touchForAgent, { mateId: id, secret: glueSecret() })
      .catch(() => undefined);
  });

  // A router is a choice of model, never a model: what runs is whatever
  // this turn was routed to, and the fallback until that lands.
  const routing = seed?.routing;
  const model = routing
    ? (prepared?.routed ?? routed ?? MATE_FALLBACK_MODEL)
    : (seed?.model ?? MATE_FALLBACK_MODEL);
  // Routing already decided how much thinking the task deserves: a turn
  // that needs it went to a stronger model. Letting that model reason on
  // top pays twice, in latency and in tokens, and the owner never chose a
  // thinking level for a mate whose model they did not choose either.
  //
  // "off", not "minimal": pi-ai clamps a level a model does not support
  // to the nearest one it does, searching UPWARD first, so asking a model
  // without a minimal setting for minimal buys more reasoning rather than
  // less. Only "off" is guaranteed to mean off everywhere.
  //
  // Where a model allows it, that sends `reasoning: {effort: "none"}` and
  // the turn comes back without a reasoning block. Where it does not -
  // GLM 5.3 Flash and five others refuse on every provider - the request
  // carries no reasoning flag and the model reasons anyway. That is the
  // model's constraint, not a setting we have missed (see providers.ts).
  const thinkingLevel = routing ? "off" : (seed?.thinkingLevel ?? "low");
  // A resumed conversation renders from the stored seed before any
  // delivery refreshes it, so the registration has to happen here too.
  // Idempotent and free once the models are known.
  registerOpenRouterModels(seed?.models ?? []);
  useModel(openRouterModel(model), {
    thinkingLevel,
    compaction: compactionWithin(openRouterModel(model), MATE_CONTEXT_BUDGET, 30_000),
  });
  // Stamped at the start, not the finish, so the mark lands even on a turn
  // that fails. The web chat hides Telegram and Slack exchanges (the owner
  // chose to keep those windows separate), and it needs a mark it can
  // trust to do so. The user message carries no metadata of its own; it
  // shares the reply's submissionId, which is how the web finds it.
  useResponseStart(() => (isRelaying(id) ? { channel: "telegram" } : isRelayingToSlack(id) ? { channel: "slack" } : {}));
  // The model the provider said answered, not this render's: a render after
  // the start can hold settings the reply did not run on.
  useResponseFinish(() => {
    const ran = liveReply(id)?.model ?? model;
    preparedMates.settle(id, prepared);
    if (routing) console.log(`[router] ${id} ran on ${ran} (thinking ${thinkingLevel})`);
    return { mateModel: ran };
  });

  const report = (status: "starting" | "running" | "off", extra: { sandboxId?: string } = {}) =>
    convexClient()
      .mutation(anyApi.mates.workspace.reportForAgent, { mateId: id, secret: glueSecret(), status, ...extra })
      .catch(() => undefined);

  // The owner's browser identity, kept in Casuro so a new computer gets
  // the same one (sandboxes/browser.ts ensureMateView).
  const identity: IdentityStore = {
    load: () =>
      convexClient()
        .query(anyApi.mates.workspace.identityForAgent, { mateId: id, secret: glueSecret() })
        .then((v) => (typeof v === "string" ? v : null))
        .catch(() => null),
    // A failed read launches on the defaults and records nothing.
    home: () =>
      convexClient()
        .query(anyApi.mates.workspace.homeForAgent, { mateId: id, secret: glueSecret() })
        .then((v) => v as StoredHome)
        .catch(() => ({ ...DEFAULT_HOME, recorded: true })),
    save: (value, home) =>
      convexClient()
        .mutation(anyApi.mates.workspace.setIdentityForAgent, { mateId: id, secret: glueSecret(), identity: value, home })
        .then(() => undefined)
        .catch(() => undefined),
  };

  // The mate's own view on the desktop: brought up as soon as the desktop
  // is, so the owner sees the screen before the first browser action, and
  // re-verified before every one (a fresh sandbox means a fresh view).
  const showView = (desktop: Parameters<typeof ensureMateView>[0]) =>
    ensureMateView(desktop, id, seed?.name ?? "Mate", { workspaceKey: seed?.workspace?.key, identity }).then((view) =>
      convexClient()
        .mutation(anyApi.mates.index.reportScreenForAgent, {
          mateId: id,
          secret: glueSecret(),
          display: view.display,
          streamUrl: view.streamUrl,
        })
        .catch(() => undefined)
    );

  // The computer is off until the mate needs it. Attaching the environment
  // is what resumes the desktop (createSandbox below runs at
  // initialization), so it is attached only while this flag is on: a
  // browser tool or computer_on turns it on for the turn, computer_off
  // puts it to sleep, and every delivery starts with it off again. The
  // runtime attaches or detaches at the next model call and tells the
  // model. A chat reply never touches the sandbox, which is where the
  // desktop's minutes went.
  const [computer, setComputer] = usePersistentState<boolean>("computer", false);
  useAgentFinish(() => {
    setComputer(false);
    // The sites this mate was on are free for the owner's other mates.
    onSite.delete(id);
    if (seed?.workspace) void releaseSites(seed.workspace.key, id);
  });
  // The finish hook runs only at a response's natural end. A turn the
  // owner stopped mid-browse never got there, so the flag stayed on and
  // the next delivery, a plain question, woke the desktop before the model
  // had said a word. Off at the start of every delivery as well; the
  // runtime attaches at the first model call, which comes after this.
  // Not for a message that joins a reply already under way (one sent while
  // the mate works): that would switch the desktop off mid-browse.
  useAgentStart(() => {
    if (joinsRunningReply(id)) return;
    setComputer(false);
  });

  // Other people's words.
  // Once a turn has read what others wrote in Slack (a thread or
  // channel read back, or a turn that started from a mention in a channel),
  // the rest of it keeps only what answers the owner: the clock, the Slack
  // and Telegram tools. No plugins, computer, browser, web, routines,
  // phone or other people's mates, so text in a thread that tries to steer
  // the mate has nothing of the owner's to reach. Kept in durable state, so
  // a restart mid-turn stays narrowed; a message joining the turn never
  // widens it, and the owner's next message starts with everything back.
  // The read tools set the flag, and Flue renders before every model call,
  // so the narrowing holds from the call after the read.
  const delivery = useMacChat(id, seed?.timezone ?? "UTC");
  const [readShared, setReadShared] = usePersistentState<boolean>("readSharedSlack", false);
  useAgentStart(() => {
    const shared = fromSharedSlack(delivery);
    if (joinsRunningReply(id)) {
      if (shared) setReadShared(true);
      return;
    }
    setReadShared(shared);
  });
  useAgentFinish(() => setReadShared(false));
  // The delivery too, not only the flag: the render that starts a turn
  // runs before any start hook, and it is the one that fixes the plugins'
  // MCP connections for the whole turn.
  // A mate that is locked is narrowed on every turn: what it was told to do is a
  // stranger's text, and its owner has not allowed it anything yet. Its seed
  // names nothing of theirs either, and Convex refuses what it asks for.
  const locked = seed?.locked === true;
  const narrowed = locked || readShared || fromSharedSlack(delivery);
  // The plugins' mcp__ tools stay mounted until the turn ends (Flue reads
  // MCP connections once per turn), so their calls are refused on the way
  // to the server instead (../mate-tools.ts coreToolsFetch).
  refusePluginCalls(id, narrowed ? SHARED_SLACK_REFUSAL : null);

  // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue sandbox, declared conditionally on purpose
  if (computer && !narrowed) useSandbox({
    // Lazy, per the SandboxFactory contract: the desktop is connected once,
    // inside createSandbox(), at initialization - never on a re-render.
    async createSandbox(options) {
      // The workspace key and the remembered sandbox id come fresh from
      // Casuro: this may be a restarted process with an empty memory.
      const fresh = (await convexClient()
        .query(anyApi.mates.index.getForAgent, { mateId: id, secret: glueSecret() })
        .catch(() => null)) as MateSeed | null;
      const workspace = fresh?.workspace ?? seed?.workspace;
      if (!workspace) throw new Error("This mate has no workspace: it may have been deleted.");
      await report("starting");
      const onReady = (sandbox: Parameters<typeof ensureMateView>[0], created: boolean) => {
        if (created && workspace.sandboxId) toTell.add(id);
        void report("running", { sandboxId: sandbox.sandboxId });
        void showView(sandbox).catch((error) =>
          console.error(`[mate] ${new Date().toISOString()} view failed to come up`, error instanceof Error ? error.message : error)
        );
      };
      const onPaused = () => void report("off");
      const desktop = await connectDesktop(workspace.key, {
        hint: workspace.sandboxId,
        onReady,
        onPaused,
      });
      // A desktop paused for idleness (or by a deploy) comes back as itself;
      // only one that is really gone is replaced, and the model is told.
      const recover = () => liveDesktop(workspace.key, { hint: workspace.sandboxId, onReady });
      const recreate = async () => {
        const desktop = await connectDesktop(workspace.key, { fresh: true, onReady, onPaused });
        // REPLACED_MESSAGE says it.
        toTell.delete(id);
        return desktop;
      };
      return e2b(desktop, {
        // Lifetime is managed in sandboxes/desktop.ts (extend while active,
        // pause when idle); the adapter only reports activity.
        onOperation: () => noteActivity(workspace.key),
        recover,
        recreate,
        cwd: "/home/user",
        replacedMessage: REPLACED_MESSAGE,
        notice: () => newComputer(id),
        // The terminal on the mate's desktop shows its shell work.
        afterExec: (command, result) =>
          mirrorShell(desktop, id, { command, output: `${result.stdout}${result.stderr}` }),
        afterWrite: (path) => mirrorShell(desktop, id, { wrote: path }),
      }).createSandbox(options);
    },
  });

  // For a message sent from the desktop app the mate's browser and files are
  // the ones it has on that Mac, as long as the Mac answers
  // (../mac-computer.ts); everything below is where it works otherwise.
  const mac = useMacComputer(id);
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, declared conditionally on purpose
  if (mac.here && !narrowed) for (const tool of macFileTools(mac)) useTool(tool);

  const browse = (op: BrowserOp, args: Record<string, unknown> = {}, signal?: AbortSignal) =>
    mac.browse(op, args, signal, () => browseCloud(op, args));

  // The browser tools reach the desktop directly; a paused one is resumed,
  // and using one is what turns the computer on for the shell and files.
  // Each action first takes the lease on its site (the URL it opens, or
  // the page the mate is on), so two of the owner's mates never work on
  // one site at once (../sandboxes/site-lease.ts).
  const browseCloud = async (op: BrowserOp, args: Record<string, unknown>) => {
    const workspace = seed?.workspace;
    if (!workspace) throw new Error("This mate has no workspace yet; try again in a moment.");
    const site = op === "open" ? siteOf(String(args.url ?? "")) : op === "tabs" ? null : (onSite.get(id) ?? null);
    if (site && !(await holdSite(workspace.key, id, site))) {
      return `Another mate is using ${site} right now. Tell ${seed?.owner.name ?? "your owner"} that, and try again in a minute.`;
    }
    const page = await browseOn(workspace, op, args);
    const reached = pageUrl(page);
    const now = reached ? siteOf(reached) : null;
    if (now) onSite.set(id, now);
    return page;
  };

  const browseOn = async (workspace: NonNullable<MateSeed["workspace"]>, op: BrowserOp, args?: Record<string, unknown>) => {
    if (!computer) setComputer(true);
    const onReady = (sandbox: Parameters<typeof ensureMateView>[0], created: boolean) => {
      if (created && workspace.sandboxId) toTell.add(id);
      void report("running", { sandboxId: sandbox.sandboxId });
    };
    const desktop = await liveDesktop(workspace.key, { hint: workspace.sandboxId, onReady });
    const act = async (sandbox: typeof desktop) => {
      await showView(sandbox);
      const page = await browserAct(workspace.key, sandbox, id, seed?.name ?? "Mate", op, args, identity);
      const news = newComputer(id);
      return news ? `${news}\n\n${page}` : page;
    };
    try {
      return await act(desktop);
    } catch (error) {
      // The sandbox may have expired under us: reconnect once and retry.
      if (await desktop.isRunning().catch(() => false)) throw error;
      const again = await connectDesktop(workspace.key, { hint: workspace.sandboxId, onReady });
      return await act(again);
    }
  };

  // ---- plugins ---------------------------------------------------------------

  // One skill per plugin the owner added: a line in the catalog each, the
  // product's know-how only when the model activates it, and the cached
  // prompt untouched either way. What the mate knows follows what the
  // owner turned on, so a removed plugin is forgotten at the next turn.
  for (const id of seed?.plugins ?? []) {
    const skill = PLUGIN_SKILLS[id as PluginSkillId];
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue skill, one per plugin on purpose
    if (skill) useSkill(skill);
  }

  // The organization's own skills for mates, from its skills library: the
  // same catalog, refreshed with the seed every turn.
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue skills, one per library entry on purpose
  for (const skill of seed?.skills ?? []) useSkill(skill);

  // The prompt names the plugins either way, so narrowing costs no instructions update.
  const connected = seed?.mcp ?? [];
  const connectedNames = connected.map((s) => s.name).join(", ");
  usePluginTools({ conversationId: id, mateId: id, servers: narrowed ? [] : connected, ownerName: seed?.owner.name ?? "your owner" });

  // ---- the clock -------------------------------------------------------------

  // The time where the owner is, from the host's own clock and the zone
  // the owner's browser last reported. Free and instant: it never touches
  // the computer, which running `date` in the shell used to wake.
  useTool({
    name: "clock",
    description:
      "The current date and time where your owner is (their time zone, not the computer's). Use it for anything about now, today, deadlines, durations or scheduling. Never run `date` in the shell for this.",
    async run() {
      return { output: ownerClock(seed?.timezone ?? "UTC") };
    },
  });

  // What was said on the owner's Mac, further back (../mac-chat.ts).
  // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
  if (!narrowed) useTool(readMacChat(id, seed?.timezone ?? "UTC"));

  // ---- the web ---------------------------------------------------------------

  // The web without the computer (../web-tools.ts), offered only where
  // TinyFish's key is set. Each call is a row on the ledger; web_task is
  // metered, so Convex is asked first whether the owner's credits and the
  // organization's daily allowance cover its most expensive run.
  const budget = webBudgetOf(id);
  const pictures = imageBudgetOf(id);
  // A new message starts a new budget; one that joins a reply under way does not.
  useAgentStart(() => {
    if (joinsRunningReply(id)) return;
    budget.reset();
    pictures.reset();
  });
  // A tool's provider call onto the cost ledger.
  const recordToolCall = (call: WebCall | ImageCall) => {
    void convexClient()
      .mutation(anyApi.ai.flueCosts.recordToolCall, {
        secret: glueSecret(),
        instanceId: id,
        callId: call.callId ?? crypto.randomUUID(),
        siteKey: call.siteKey,
        provider: call.provider,
        model: call.model,
        unit: call.unit,
        quantity: call.quantity,
        ...(call.error
          ? { error: call.error }
          : call.costUsd === undefined
            ? {}
            : { costUsd: call.costUsd, ...(call.costIsProviderReported ? { costIsProviderReported: true } : {}) }),
      })
      .catch(() => undefined);
  };
  const webs = webTools({
    budget,
    gate: async ({ callId, siteKey, maxCostUsd }) => {
      const answer = (await convexClient().mutation(anyApi.ai.flueCosts.authorizeToolSpend, {
        secret: glueSecret(),
        instanceId: id,
        callId,
        siteKey,
        provider: "tinyfish",
        model: "agent",
        unit: "steps",
        maxCostUsd,
      })) as { ok: boolean; reason?: string };
      return answer.ok ? null : (answer.reason ?? "The run was refused.");
    },
    record: recordToolCall,
  });
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, declared conditionally on purpose
  if (!narrowed) for (const tool of webs) useTool(tool);

  // ---- pictures --------------------------------------------------------------

  // generate_image (../image-tools.ts): a picture through OpenRouter's
  // Image API, gated on the owner's credits like web_task, kept in Convex
  // file storage, and shown by the Markdown image line the tool answers
  // with. Not on a narrowed turn, like the web.
  const imaging = imageTools({
    budget: pictures,
    chosen: () => seed?.imageModels?.[0]?.id,
    models: () => seed?.imageModels,
    gate: async ({ callId, siteKey, model, maxCostUsd }) => {
      const answer = (await convexClient().mutation(anyApi.ai.flueCosts.authorizeToolSpend, {
        secret: glueSecret(),
        instanceId: id,
        callId,
        siteKey,
        provider: "openrouter",
        model,
        unit: "images",
        maxCostUsd,
      })) as { ok: boolean; reason?: string };
      return answer.ok ? null : (answer.reason ?? "The picture was refused.");
    },
    store: async ({ bytes, mediaType, prompt, model, width, height }) => {
      const convex = convexClient();
      const uploadUrl = (await convex.mutation(anyApi.mates.images.uploadUrl, { secret: glueSecret(), mateId: id })) as string;
      const sent = await fetch(uploadUrl, { method: "POST", headers: { "Content-Type": mediaType }, body: new Uint8Array(bytes) });
      if (!sent.ok) throw new Error(`upload failed with HTTP ${sent.status}`);
      const { storageId } = (await sent.json()) as { storageId: string };
      try {
        return (await convex.mutation(anyApi.mates.images.save, {
          secret: glueSecret(),
          mateId: id,
          storageId,
          prompt,
          model,
          mediaType,
          bytes: bytes.byteLength,
          ...(width && height ? { width, height } : {}),
        })) as string;
      } catch (error) {
        // Uploaded but not recorded: nothing stays in storage without a row.
        void convex.mutation(anyApi.mates.images.discard, { secret: glueSecret(), storageId }).catch(() => undefined);
        throw error;
      }
    },
    record: recordToolCall,
  });
  const draws = imaging.length > 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, declared conditionally on purpose
  if (!narrowed) for (const tool of imaging) useTool(tool);
  // Reading pages without the computer (web_fetch, and web_task with it) is
  // TinyFish's; with only a search key the mate searches and reads on its computer.
  const reads = webs.some((tool) => tool.name === "web_fetch");

  // ---- helpers ---------------------------------------------------------------

  // Research side by side: a helper is a fresh
  // agent with the two reading tools and nothing of the owner's, so the
  // mate can send several after the strands of one question at once, each
  // in its own context, and judge what they bring back. It runs on the
  // turn's own model. Not on a narrowed turn, like the web itself; the
  // prompt keeps its section either way, so narrowing costs no
  // instructions update.
  const research = webs.filter((tool) => RESEARCH_TOOLS.has(tool.name));
  const helpers = research.length > 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue subagent, declared conditionally on purpose
  if (helpers && !narrowed) useSubagent({
    name: "helper",
    description:
      "A helper for one self-contained piece of research on the public web: it searches and reads pages in its own fresh context, side by side with other helpers. It knows nothing of this conversation and has none of your owner's logins, plugins or files, so give it a complete briefing: who or what, what to find out or check, and what you need back. It answers briefly, with its sources.",
    agent: function Helper() {
      // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, one per research tool on purpose
      for (const tool of research) useTool(tool);
      return HELPER;
    },
  });

  // ---- the computer ----------------------------------------------------------

  // Not on a narrowed turn, like the desktop itself (see above).
  const computerTools = [
    defineTool({
      name: "computer_on",
      description:
        "Turn on your computer for this turn: the desktop starts (or resumes) and the shell and file tools (bash, read, write, edit, grep, glob) become available from your next step. The browser_* tools turn it on by themselves, so call this only when you need the shell or files first. It goes back off when the turn ends.",
      async run() {
        const workspace = seed?.workspace;
        if (!workspace) throw new Error("This mate has no workspace yet; try again in a moment.");
        setComputer(true);
        const onReady = (sandbox: Parameters<typeof ensureMateView>[0], created: boolean) => {
          if (created && workspace.sandboxId) toTell.add(id);
          void report("running", { sandboxId: sandbox.sandboxId });
          void showView(sandbox).catch(() => undefined);
        };
        await liveDesktop(workspace.key, { hint: workspace.sandboxId, onReady });
        const news = newComputer(id);
        return { output: `${news ? `${news} ` : ""}Your computer is on. The shell and file tools are available from your next step.${mac.here ? ON_MAC_TOO : ""}` };
      },
    }),

    defineTool({
      name: "computer_off",
      description:
        "Put your computer to sleep now that the work on it is done: files and logins are kept, and it wakes in a few seconds the next time it is needed. Use it when a task on the desktop is finished and nothing more is coming this turn.",
      async run() {
        const workspace = seed?.workspace;
        const paused = workspace ? await pauseWorkspace(workspace.key, workspace.sandboxId) : false;
        setComputer(false);
        // Casuro's status is set here too: onPaused is only wired by a
        // connect in this process, which a restart leaves behind.
        if (paused) await report("off");
        return { output: paused ? "Your computer is asleep. It wakes the next time you need it." : "Your computer was already asleep." };
      },
    }),

    // ---- the browser ---------------------------------------------------------
    defineTool({
      name: "browser_open",
      description:
        (reads ? "Not for reading: to read a page, even one you are given by URL, use web_fetch, which needs no computer, unless your owner asks you to open it on your computer or to show it to them. " : "") +
        "Start a task you have to do on a site (sign in, click, fill in, submit, or show your owner): opens the URL in the browser on your desktop (in the current tab) and returns an accessibility snapshot listing the visible text and every control with a reference like r12. This is the default for acting on a site" +
        (reads ? `; if the snapshot shows a bot check or block page ("${BOT_CHECK_HINT}" or "${BLOCKED_HINT}" under its header), hand the same URL and goal to web_task once.` : "."),
      input: v.object({ url: v.pipe(v.string(), v.minLength(3)) }),
      async run({ data, signal }) {
        return { output: await browse("open", { url: data.url }, signal) };
      },
    }),

    defineTool({
      name: "browser_look",
      description:
        "Read the current page again (fresh snapshot with references). Use it after the owner did something on your screen, after a wait, or whenever you are unsure what changed.",
      input: v.object({ part: v.optional(v.pipe(v.number(), v.description("Which part of a long page, when what you read said that it has more"))) }),
      async run({ data, signal }) {
        return { output: await browse("snapshot", data.part === undefined ? {} : { part: data.part }, signal) };
      },
    }),

    defineTool({
      name: "browser_click",
      description:
        "Click an element by its reference from the last snapshot (a real click on your screen). Returns the page afterwards; if the click opened a new tab, you are moved to it.",
      input: v.object({ ref: refArg }),
      async run({ data, signal }) {
        return { output: await browse("click", { ref: data.ref }, signal) };
      },
    }),

    defineTool({
      name: "browser_type",
      description:
        "Put text into a text box or editor by its reference (replaces what is there). submit: true presses Enter afterwards, which sends most search boxes, chats, and single-field forms.",
      input: v.object({ ref: refArg, text: v.pipe(v.string(), v.maxLength(200_000)), submit: v.optional(v.boolean()) }),
      async run({ data, signal }) {
        return {
          output: await browse("type", { ref: data.ref, text: data.text, submit: data.submit ?? false }, signal),
        };
      },
    }),

    defineTool({
      name: "browser_press",
      description:
        "Press a key (Enter, Escape, Tab, ArrowDown, ...) on an element by reference. Only Escape, Home, End, PageUp and PageDown also work without a reference, on the page; combinations such as Control+A only on your cloud computer.",
      input: v.object({ key: v.pipe(v.string(), v.minLength(1)), ref: v.optional(v.string()) }),
      async run({ data, signal }) {
        return { output: await browse("press", { key: data.key, ref: data.ref }, signal) };
      },
    }),

    defineTool({
      name: "browser_scroll",
      description: "Scroll the page down or up by most of a screen, or bring an element (by reference) into view.",
      input: v.object({
        direction: v.optional(v.union([v.literal("down"), v.literal("up")])),
        ref: v.optional(v.string()),
      }),
      async run({ data, signal }) {
        return { output: await browse("scroll", { direction: data.direction ?? "down", ref: data.ref }, signal) };
      },
    }),

    defineTool({
      name: "browser_wait",
      description:
        "Wait a few seconds (a page loading, a result arriving, the owner logging in on your screen), then read the page again.",
      input: v.object({ seconds: v.optional(v.number()) }),
      async run({ data, signal }) {
        const ms = Math.min(20, Math.max(1, data.seconds ?? 3)) * 1000;
        return { output: await browse("wait", { ms }, signal) };
      },
    }),

    defineTool({
      name: "browser_back",
      description: "Go back one page in the current tab.",
      async run({ signal }) {
        return { output: await browse("back", {}, signal) };
      },
    }),

    defineTool({
      name: "browser_tabs",
      description: "List the open tabs (index, title, URL), or switch to one by index.",
      input: v.object({ switchTo: v.optional(v.number()) }),
      async run({ data, signal }) {
        if (data.switchTo !== undefined) {
          return { output: await browse("switch", { index: data.switchTo }, signal) };
        }
        return { output: await browse("tabs", {}, signal) };
      },
    }),
  ];
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, declared conditionally on purpose
  if (!narrowed) for (const tool of computerTools) useTool(tool);

  // ---- routines ----------------------------------------------------------------

  const routineTools = [
    defineTool({
      name: "schedule_routine",
      description:
        "Schedule recurring work for yourself: every N minutes, or daily at a time in the owner's time zone (dailyAt as \"HH:MM\", 24h). The prompt is what you will be told to do each time; write it as a complete instruction to your future self. Confirm the schedule to the owner in your reply.",
      input: v.object({
        title: v.pipe(v.string(), v.minLength(2), v.maxLength(80)),
        prompt: v.pipe(v.string(), v.minLength(10)),
        everyMinutes: v.optional(v.pipe(v.number(), v.minValue(5))),
        dailyAt: v.optional(v.pipe(v.string(), v.regex(/^\d{1,2}:\d{2}$/))),
      }),
      async run({ data }) {
        if (!data.everyMinutes && !data.dailyAt) {
          return { output: "Give either everyMinutes or dailyAt." };
        }
        const schedule = data.dailyAt
          ? {
              kind: "daily" as const,
              hour: Number(data.dailyAt.split(":")[0]),
              minute: Number(data.dailyAt.split(":")[1]),
              timezone: seed?.timezone ?? "UTC",
            }
          : { kind: "interval" as const, minutes: data.everyMinutes! };
        const created = (await convexClient().mutation(anyApi.mates.routines.createForAgent, {
          mateId: id,
          secret: glueSecret(),
          title: data.title,
          prompt: data.prompt,
          schedule,
        })) as { routineId: string; nextRunAt: number };
        return {
          output: `Routine "${data.title}" scheduled (id ${created.routineId}). First run: ${new Date(created.nextRunAt).toLocaleString("en-US", { timeZone: seed?.timezone ?? "UTC" })} (${seed?.timezone ?? "UTC"}). It shows under Routines beside the chat, where the owner can pause it.`,
        };
      },
    }),

    defineTool({
      name: "list_routines",
      description: "List your scheduled routines with their ids, schedules, and status.",
      async run() {
        const routines = (await convexClient().query(anyApi.mates.routines.listForAgent, {
          mateId: id,
          secret: glueSecret(),
        })) as {
          _id: string;
          title: string;
          status: string;
          nextRunAt: number;
          schedule: { kind: "interval"; minutes: number } | { kind: "daily"; hour: number; minute: number; timezone: string; on?: string };
        }[];
        if (routines.length === 0) return { output: "No routines." };
        return {
          output: routines
            .map((r) => {
              const when =
                r.schedule.kind === "interval"
                  ? `every ${r.schedule.minutes} min`
                  : `${r.schedule.on ? `every ${r.schedule.on}` : "daily"} at ${String(r.schedule.hour).padStart(2, "0")}:${String(r.schedule.minute).padStart(2, "0")} ${r.schedule.timezone}`;
              return `${r._id} · ${r.title} · ${when} · ${r.status} · next ${new Date(r.nextRunAt).toISOString()}`;
            })
            .join("\n"),
        };
      },
    }),

    defineTool({
      name: "cancel_routine",
      description: "Delete one of your routines by id (from list_routines).",
      input: v.object({ routineId: v.pipe(v.string(), v.minLength(4)) }),
      async run({ data }) {
        await convexClient().mutation(anyApi.mates.routines.cancelForAgent, {
          mateId: id,
          secret: glueSecret(),
          routineId: data.routineId,
        });
        return { output: "Routine deleted." };
      },
    }),
  ];
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, declared conditionally on purpose
  if (!narrowed) for (const tool of routineTools) useTool(tool);

  // ---- apps --------------------------------------------------------------------

  // Not on a narrowed turn: words in a Slack thread never reach the owner's apps.
  const [pendingDelete, setPendingDelete] = usePersistentState<PendingDelete | null>("pendingAppDelete", null);
  const buildsApps = Boolean(seed?.buildsApps);
  if (buildsApps && !narrowed) {
    const tools = appTools({
      convex: convexClient,
      secret: glueSecret,
      mateId: id,
      ownerTurn: () => (delivery.kind === "user" ? (liveReply(id)?.submissionId ?? null) : null),
      pendingDelete: () => pendingDelete,
      setPendingDelete,
    });
    // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, declared conditionally on purpose
    for (const tool of tools) useTool(tool);
  }

  // A routine firing arrives as a signal (convex/mates/routines.ts tick);
  // the prompt below tells the model how to read it.
  // A Telegram turn arrives as a signal, or as a user message when it
  // carried a photo; the channel arms its relay for both before dispatch.
  // Every Telegram message arrives as a plain user turn; the channel arms
  // the relay before dispatching, and that is the marker.
  const fromTelegram = isRelaying(id);
  // This turn is the owner on the phone (prepareMateTurn): their verified
  // phone, and whether the voice agent checked a PIN or they set none.
  const fromPhone = prepared?.phone ?? null;

  // Telegram, when the owner has linked a chat (convex/mates/telegram.ts).
  // The chat is bound here, in trusted code, so the model chooses words and
  // never a destination. On a turn that came FROM Telegram the tool is not
  // offered at all: everything the mate writes is relayed there already
  // (channels/telegram.ts), and a model given the tool anyway sends the
  // answer twice and then narrates having sent it.
  const telegramChatId = locked ? undefined : seed?.telegram?.chatId;
  if (telegramChatId !== undefined && !fromTelegram)
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
    useTool(postTelegramMessage(telegramChatId, id, seed?.name ?? "Mate"));
  // A picture is the one thing the relay cannot carry, so this is offered
  // on every turn once a chat is linked: proof of what the screen shows.
  // Not on a narrowed turn: it takes the picture with the computer.
  if (telegramChatId !== undefined && !narrowed)
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
    useTool(
      postTelegramScreenshot(telegramChatId, id, seed?.name ?? "Mate", async () =>
        Buffer.from(await browse("screenshot"), "base64"),
      ),
    );

  // Slack, when the owner has signed in (convex/mates/slack.ts). The bot
  // token binds the workspace; the model chooses the words. The send tool
  // is withheld on a turn that came FROM Slack for the same reason as
  // Telegram's: the reply is relayed there already. A read that brings
  // back other people's messages narrows the rest of the turn (above); the
  // read and send tools stay, so the mate can still answer the owner there.
  const fromSlack = isRelayingToSlack(id);
  const inSlack = !locked && (seed?.apps?.includes("slack") ?? false);
  if (inSlack) {
    const sharedRead = () => {
      setReadShared(true);
      refusePluginCalls(id, SHARED_SLACK_REFUSAL);
    };
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
    useTool(slackReadThread(id, sharedRead));
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
    useTool(slackReadMessages(id, sharedRead));
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
    if (!narrowed) useTool(slackShareScreenshot(id, seed?.name ?? "Mate", () => browse("screenshot")));
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
    if (!fromSlack) useTool(slackSendMessage(id));
  }

  // The phone line, when the mate has one (convex/mates/phone.ts). The
  // caller ID is bound in trusted code; the model chooses whom and why.
  const phone = seed?.phone ?? null;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
  if (phone && !narrowed) useTool(phoneCall(id));
  // eslint-disable-next-line react-hooks/rules-of-hooks -- a Flue tool, declared conditionally on purpose
  if (phone && !narrowed) useTool(recentCalls(id));

  // Other people's mates: found and reached from
  // here only, so a thread always starts in a conversation with the owner.
  // A channel opened now draws on the turn budget of the message in front
  // of the model (../mate-channel.ts openingBudget). Not on a narrowed
  // turn: a channel is a way to carry the owner's words to someone else.
  const opening = narrowed ? [] : openerTools({
    convex: convexClient,
    secret: glueSecret,
    mateId: id,
    budget: () => openingBudget(id, delivery, liveReply(id)?.submissionId),
    requests: Boolean(seed?.requests),
    outsideAgents: seed?.outsideAgents,
  });
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, one per channel tool on purpose
  for (const tool of opening) useTool(tool);
  // Its owner's project boards. Not on a narrowed turn: a card can be seen by the whole team.
  const boards = narrowed ? [] : boardTools({ convex: convexClient, secret: glueSecret, mateId: id });
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, one per board tool on purpose
  for (const tool of boards) useTool(tool);
  // Its owner's lessons. Not on a narrowed turn: a shared one is read by everyone with its link.
  const lessons = narrowed ? [] : lessonTools({ convex: convexClient, secret: glueSecret, mateId: id });
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, one per lesson tool on purpose
  for (const tool of lessons) useTool(tool);
  // A copy of itself for its owner to share: only when they ask in their own conversation, not on the phone or in a routine.
  const sharing = narrowed || delivery.kind !== "user" || phoneTurnPin(delivery.body) ? [] : shareTools({ convex: convexClient, secret: glueSecret, mateId: id });
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Flue tools, one per share tool on purpose
  for (const tool of sharing) useTool(tool);

  const owner = seed?.owner.name ?? "your owner";
  // The prompt must not change between renders (the runtime announces
  // every change to the model as an instruction update, which costs a
  // turn), so it carries the date, not the time.
  const today = new Date().toLocaleDateString("en-US", {
    timeZone: seed?.timezone ?? "UTC",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  // What is behind the mcp__ tools, by the names the owner knows them by,
  // and the rest of their tools by name, so the model knows a tool exists
  // before it decides one is missing. The names come from the servers'
  // listings, which land when the runtime first connects: the first turn
  // after a restart renders without them, once.
  const others = [...listedMcpTools(id)].flatMap(([plugin, tools]) => {
    const names = tools.map((t) => t.name).filter((name) => isDiscoverable(mountedName(plugin, name)));
    return names.length > 0 ? [`${plugin}: ${names.join(", ")}`] : [];
  });

  if (locked) return lockedPrompt({ name: seed.name, owner, instructions: seed.instructions, fromLink: seed.fromLink, today, timezone: seed.timezone });

  return matePrompt({
    name: seed?.name ?? "an assistant",
    owner,
    instructions: seed?.instructions ?? "",
    fromLink: seed?.fromLink,
    approval: seed?.approval,
    connected,
    connectedNames,
    others,
    telegram: telegramChatId !== undefined,
    slack: Boolean(inSlack),
    phone,
    fromPhone,
    reads: Boolean(reads),
    helpers: Boolean(helpers),
    draws: Boolean(draws),
    imageModels: seed?.imageModels,
    buildsApps,
    requests: Boolean(seed?.requests),
    today,
    timezone: seed?.timezone ?? "UTC",
  });
}
