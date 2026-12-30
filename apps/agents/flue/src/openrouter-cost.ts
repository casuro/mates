// The exact cost of every model call, as OpenRouter states it (on our own
// provider keys, its fee plus the provider's bill: billedCost below). pi-ai never
// asks for it and prices tokens from its own table instead, so this wraps
// fetch: chat completions to OpenRouter go out with usage accounting
// switched on, and the final chunk of each response - the one carrying
// "usage" - is read on the way past for its "cost". Nothing else about
// the request or the stream is touched; the bytes reach pi-ai unchanged.
//
// Two more things ride on the same wrapper: a model that draws pictures
// in its own reply is asked for them, and the ones in its answer are kept
// in file storage and shown as Markdown (./drawn-images.ts); and a turn on
// a ":cheapest" variant goes out as the model's own id with OpenRouter's
// host preferences (./hosts.ts).
//
// Installed by importing this module before anything that calls fetch.

import { askForImages, keepDrawnImages } from "./drawn-images";
import { billedCost, type OpenRouterUsageCost } from "./billed-cost";
import { cheapestRequest, retryOnDefaultHosts } from "./hosts";

const COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const KEEP = 500;

export interface ModelCall {
  /** OpenRouter's generation id ("gen-..."), which the turn also carries. */
  id: string | null;
  model: string;
  cost: number;
  /** The whole prompt, cache reads and writes included (OpenRouter's prompt_tokens). */
  promptTokens: number;
  /** The whole completion, reasoning included. */
  completionTokens: number;
  /** Prompt tokens the provider served from its cache; undefined when it did not say. */
  cachedTokens?: number;
  /** Prompt tokens the provider wrote to its cache (Anthropic, Gemini explicit caching). */
  cacheWriteTokens?: number;
  /** Completion tokens spent reasoning. */
  reasoningTokens?: number;
  /** pi-ai's session header on the request; stable per conversation. */
  session: string | null;
  at: number;
}

const calls: ModelCall[] = [];

/**
 * What OpenRouter charged for one generation. The runtime knows the
 * response id, so this is an exact match rather than a guess from a time
 * window: two turns on one model at the same moment stay distinct.
 */
export function costForResponse(responseId: string): ModelCall | undefined {
  return calls.find((c) => c.id === responseId);
}

/** Calls made since a moment, optionally on one model. */
export function callsSince(at: number, model?: string): ModelCall[] {
  return calls.filter((c) => c.at >= at && (model === undefined ? true : c.model === model));
}

// One line per call: how much of the prompt the provider's cache served,
// and how many tools the request carried, so a change to the tool list
// shows as the one turn whose cache missed.
function record(call: ModelCall, tools: number): void {
  console.log(
    `[usage] ${call.model}: prompt ${call.promptTokens}, cached ${call.cachedTokens ?? "?"}, written ${call.cacheWriteTokens ?? 0}, ${tools} tools`,
  );
  calls.push(call);
  if (calls.length > KEEP) calls.splice(0, calls.length - KEEP);
}

type Usage = OpenRouterUsageCost & {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number | null; cache_write_tokens?: number | null } | null;
  completion_tokens_details?: { reasoning_tokens?: number | null } | null;
};

const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

/**
 * One generation as OpenRouter states it, in the ledger's terms: prompt
 * and completion are totals, with cache and reasoning inside them, the
 * way apps/web/convex/lib/ai/usageTokens.ts reads the same object. pi-ai's
 * own usage subtracts the cache from its `input`, which is why a Claude
 * turn used to reach the ledger as a prompt of one token.
 */
export function modelCallOf(
  body: { id?: string; model?: string; usage?: Usage | null },
  session: string | null,
  at: number,
): ModelCall | undefined {
  const usage = body.usage;
  const cost = billedCost(usage);
  if (!usage || cost === undefined) return undefined;
  return {
    id: body.id ?? null,
    model: body.model ?? "?",
    cost,
    promptTokens: usage.prompt_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? 0,
    cachedTokens: count(usage.prompt_tokens_details?.cached_tokens),
    cacheWriteTokens: count(usage.prompt_tokens_details?.cache_write_tokens),
    reasoningTokens: count(usage.completion_tokens_details?.reasoning_tokens),
    session,
    at,
  };
}

function noteUsageLine(line: string, session: string | null, tools: number): void {
  if (!line.startsWith("data: ") || !line.includes('"usage"')) return;
  try {
    const call = modelCallOf(JSON.parse(line.slice(6)) as Parameters<typeof modelCallOf>[0], session, Date.now());
    if (call) record(call, tools);
  } catch {
    // A partial or non-JSON line is not ours to worry about.
  }
}

/** Passes the stream through untouched, reading usage lines as they go by. */
function tap(body: ReadableStream<Uint8Array>, session: string | null, tools: number): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  let pending = "";
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        pending += decoder.decode(chunk, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) noteUsageLine(line.trimEnd(), session, tools);
      },
      flush() {
        if (pending) noteUsageLine(pending.trimEnd(), session, tools);
      },
    }),
  );
}

// The real fetch, kept across dev reloads: re-evaluating this module must
// wrap the original, not the previous wrapper.
const original: typeof fetch = ((globalThis as { __casuroOriginalFetch?: typeof fetch }).__casuroOriginalFetch ??=
  globalThis.fetch);

// A request that never got an answer: fetch threw before any response came
// back (a reset or refused connection, a stale pooled socket that undici
// reports as UND_ERR_SOCKET, a failed TLS handshake). The OpenAI SDK
// under pi-ai reports it as "Connection error.", and before Flue 2.0.4 a
// build turn that failed that way stopped dead until someone
// sent another message. Flue now retries such a turn itself, but as a
// failed turn: the error response is kept in the conversation, the context
// rebuilt, and the turn run again after a back-off, three times at most
// (pi-ai's own request retry is off, since Flue passes no maxRetries).
// Resending the request here first keeps a dropped connection invisible:
// nothing failed is recorded, and the answer comes a second later instead
// of after a retried turn. Flue's retry stays the second line.
// Only failures before a response: an HTTP error status, or a stream that
// breaks after it started, reaches the model runtime as it always did.
const RETRY_DELAYS_MS = [1000, 3000, 8000];

export async function sendWithRetry(
  input: RequestInfo | URL,
  init: RequestInit,
  send: typeof fetch = original,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send(input, init);
    } catch (error) {
      if (init.signal?.aborted || attempt >= RETRY_DELAYS_MS.length) throw error;
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : null;
      console.warn(
        `[openrouter] request failed before a response (${error instanceof Error ? error.message : String(error)}` +
          `${cause ? `: ${(cause as Error & { code?: string }).code ?? cause.message}` : ""}); retry ${attempt + 1} of ${RETRY_DELAYS_MS.length}`,
      );
      await wait(RETRY_DELAYS_MS[attempt]);
      if (init.signal?.aborted) throw error;
    }
  }
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url !== COMPLETIONS || typeof init?.body !== "string") return original(input, init);

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return original(input, init);
  }
  const tools = Array.isArray(parsed.tools) ? parsed.tools.length : 0;
  parsed.usage = { include: true };
  const cheapest = cheapestRequest(parsed);
  // The model, when it is one that draws and was asked to.
  const draws = askForImages(parsed) ? (parsed.model as string) : null;

  const headers = new Headers(init.headers);
  // pi-ai sends OpenRouter its session as "x-session-id" (the affinity
  // header that keeps a conversation on one provider's cache), and other
  // OpenAI-compatible hosts as "x-client-request-id".
  const session = headers.get("x-session-id") ?? headers.get("x-client-request-id");
  let res = await sendWithRetry(input, { ...init, body: JSON.stringify(parsed) });
  if (retryOnDefaultHosts(res.status, cheapest)) {
    // No host of this model meets the preferences (one served only below
    // fp8): the turn runs where it ran before cheapest routing.
    console.warn(`[openrouter] ${parsed.model as string}: no host at fp8 or better; sent again on default routing`);
    delete parsed.provider;
    res = await sendWithRetry(input, { ...init, body: JSON.stringify(parsed) });
  }
  if (!res.body) return res;

  if (res.headers.get("content-type")?.includes("text/event-stream")) {
    return new Response(tap(draws ? keepDrawnImages(res.body, draws) : res.body, session, tools), {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  }

  // A non-streamed reply carries the same usage object at the top level.
  const clone = res.clone();
  void clone
    .json()
    .then((json: Parameters<typeof modelCallOf>[0]) => {
      const call = modelCallOf(json, session, Date.now());
      if (call) record(call, tools);
    })
    .catch(() => undefined);
  return res;
}) as typeof fetch;
