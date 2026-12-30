import { observe } from "@flue/runtime";
import { createCorrelator } from "./correlate";
import { costForResponse } from "./openrouter-cost";
import { turnUsage, type PiUsage } from "./turn-usage";
import { claimDrawn } from "./drawn-images";
import { isRoutedTurn } from "./routing";
import { baseModelId } from "./hosts";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";

// Watches every agent's events: it books each model turn to the cost ledger
// and keeps the reply each instance is running. Imported for its side effect
// at the top of app.ts.
//
// Correlation notes:
// - The URL slug is the envelope's `instanceId`; the `conversationId` is an
//   internal conv_* id.
// - Events inside a delegated task carry `taskId`. Which instance they
//   belong to is traced through unique ids only (./correlate.ts), never
//   session names, which repeat.

interface FlueEventLike {
  type: string;
  instanceId?: string;
  conversationId?: string;
  session?: string;
  parentSession?: string;
  taskId?: string;
  agent?: string;
  toolName?: string;
  turnId?: string;
  isError?: boolean;
  request?: {
    providerId?: string;
    requestedModel?: string;
  };
  response?: {
    responseId?: string;
    responseModel?: string;
    usage?: PiUsage;
    error?: { message?: string };
  };
  delta?: string;
  content?: string;
  [key: string]: unknown;
}

function convex(): ConvexHttpClient | null {
  // ConvexHttpClient concatenates paths onto the address verbatim, so a
  // trailing slash produces "https://host//api/query", which the deployment
  // 404s with an empty body - every call fails with an unhelpful error.
  const url = process.env.CONVEX_URL?.replace(/\/+$/, "");
  return url ? new ConvexHttpClient(url) : null;
}

const secret =
  process.env.FLUE_AGENT_SECRET ??
  process.env.EVAL_AGENT_SECRET ??
  process.env.BUILDER_SECRET ??
  "";

// The reply each instance is running, and the last tool call it started in
// it: a message sent mid-run joins the reply after that call
// (./joined-deliveries.ts). Reset whenever an attempt starts (Flue emits
// submission_running on every attempt, recoveries included); a subagent
// task's calls are not the reply's. It also keeps the model the provider
// said answered the reply's last turn, which is what a reply is labelled
// with (agents/mate.ts).
export interface LiveReply {
  submissionId: string;
  lastToolCallId?: string;
  model?: string;
}
const liveReplies = new Map<string, LiveReply>();
export function liveReply(instanceId: string): LiveReply | undefined {
  return liveReplies.get(instanceId);
}

const costStarts = new Map<string, Promise<unknown>>();

const correlator = createCorrelator();

// Cost capture keys on the *instance*: a flue conversation id already names
// the thing it works on (a mates id, a microAppSessions id), and Convex
// resolves the owner from it.
const resolveInstance = (e: FlueEventLike) => correlator.resolveInstance(e);

function costKey(instanceId: string, turnId: string) {
  return `${instanceId}:${turnId}`;
}

function startCostEventFromFlue(
  instanceId: string,
  agent: string,
  turnId: string,
  request: FlueEventLike["request"],
) {
  const client = convex();
  if (!client || !secret) return;
  const key = costKey(instanceId, turnId);
  const start = client
    .mutation(anyApi.ai.flueCosts.start, {
      secret,
      instanceId,
      turnId,
      agent,
      provider: request?.providerId ?? "openrouter",
      // The model's own id: a ":cheapest" variant is how it was hosted, not what ran.
      model: request?.requestedModel ? baseModelId(request.requestedModel) : "unknown",
      ...(isRoutedTurn(instanceId, request?.requestedModel) ? { routed: true } : {}),
    })
    .catch(() => {});
  costStarts.set(key, start);
  void start.finally(() => costStarts.delete(key));
}

function recordCostEventFromFlue(
  instanceId: string,
  agent: string,
  e: FlueEventLike,
) {
  // Pictures the model drew in this response now have a conversation to
  // be recorded under (./drawn-images.ts).
  if (e.response?.responseId) claimDrawn(instanceId, e.response.responseId);
  if (!e.turnId) return;
  const client = convex();
  if (!client || !secret) return;
  const key = costKey(instanceId, e.turnId);
  const billed = e.response?.responseId ? costForResponse(e.response.responseId) : undefined;
  // OpenRouter's own figures for this generation when we caught them, else
  // pi-ai's, whose price table holds zeros for the models we register
  // ourselves; the flag tells the ledger which claim it is being handed.
  const usage = turnUsage(e.response?.usage, billed);
  void (costStarts.get(key) ?? Promise.resolve()).then(() =>
    client
      .mutation(anyApi.ai.flueCosts.record, {
        secret,
        instanceId,
        turnId: e.turnId,
        agent,
        provider: e.request?.providerId ?? "openrouter",
        model: baseModelId(e.response?.responseModel ?? e.request?.requestedModel ?? "unknown"),
        ...(isRoutedTurn(instanceId, e.request?.requestedModel) ? { routed: true } : {}),
        providerRequestId: e.response?.responseId,
        usage,
        error: e.response?.error?.message ?? (e.isError ? "Flue model turn failed" : undefined),
      })
      .catch(() => {}),
  );
}

observe((event) => {
  const e = event as unknown as FlueEventLike;
  const instanceId = resolveInstance(e);
  const agent = e.taskId ? `task:${e.taskId}` : "lead";

  if (instanceId && !e.taskId) {
    if (e.type === "submission_running" && typeof e["submissionId"] === "string") {
      liveReplies.set(instanceId, { submissionId: e["submissionId"] as string });
    } else if (e.type === "tool_start" && typeof e["toolCallId"] === "string") {
      const reply = liveReplies.get(instanceId);
      if (reply) reply.lastToolCallId = e["toolCallId"] as string;
    } else if (e.type === "turn") {
      const reply = liveReplies.get(instanceId);
      const model = e.response?.responseModel ?? e.request?.requestedModel;
      if (reply && model) reply.model = baseModelId(model);
    } else if (e.type === "submission_settled") {
      liveReplies.delete(instanceId);
    }
  }

  if (instanceId) {
    if (e.type === "turn_request" && e.turnId) {
      startCostEventFromFlue(instanceId, agent, e.turnId, e.request);
    } else if (e.type === "turn") {
      recordCostEventFromFlue(instanceId, agent, e);
    }
  }
});
