import { auth } from "@clerk/nextjs/server";
import { ConvexHttpClient } from "convex/browser";
import { NextResponse, type NextRequest } from "next/server";

// Same-origin proxy in front of the Flue app (apps/agents/flue/). The browser
// never learns Flue's address or bearer token: every request is authorized
// here with the caller's Clerk session plus a Convex access query, then
// forwarded verbatim. That includes the durable-stream updates feed, whose
// body is piped through as it arrives, so the UI streams instead of polling.
//
// Route handlers (src/app/api/flue/*) own the authorization decision; this
// module owns reaching Flue.

export interface FlueUpstream {
  url: string;
  token: string | undefined;
}

export type FlueAgentKind = "builder" | "mate";

// One Flue app hosts every agent, so FLUE_EVAL_URL / FLUE_EVAL_TOKEN (the
// deployed names; the Convex dispatch reads the same pair)
// serve both. FLUE_BUILDER_URL / FLUE_BUILDER_TOKEN optionally point the
// builder somewhere else, which is how local development runs it against a
// Flue dev server. With nothing configured, development falls back to the dev server's port.
// Mates ride with the builder: both are developed against the local server.
export function flueUpstream(kind: FlueAgentKind): FlueUpstream | null {
  const override =
    kind === "builder" || kind === "mate" ? process.env.FLUE_BUILDER_URL : undefined;
  const configured = (override || process.env.FLUE_EVAL_URL)?.replace(/\/+$/, "");
  const url =
    configured ||
    (process.env.NODE_ENV === "development" ? "http://localhost:8787" : undefined);
  if (!url) return null;
  const token = override
    ? process.env.FLUE_BUILDER_TOKEN
    : (process.env.FLUE_EVAL_TOKEN ?? process.env.FLUE_ACCESS_TOKEN);
  return { url, token };
}

// A Convex client acting as the signed-in user, so access queries enforce
// the same membership rules as the rest of the app.
export async function convexAsCaller(): Promise<ConvexHttpClient | null> {
  const session = await auth();
  if (!session.userId || !session.sessionId) return null;
  const token = await cachedConvexToken(session.sessionId, () => session.getToken({ template: "convex" }));
  if (!token) return null;
  const convex = new ConvexHttpClient(process.env.NEXT_PUBLIC_CONVEX_URL!);
  convex.setAuth(token);
  return convex;
}

// A live conversation reads this route every couple of seconds, and each
// read minted a fresh Clerk token - a network round trip to Clerk before
// the request had done anything. The token is good for an hour (its exp
// claim, measured), so one per session is reused until shortly before it
// expires. Keyed by Clerk session id, so one user's token never serves
// another, and bounded so a long-lived process cannot grow it without end.
const TOKEN_REUSE_MS = 50 * 60 * 1000;
const TOKEN_CACHE_MAX = 1000;
const tokenCache = new Map<string, { token: string; mintedAt: number }>();

async function cachedConvexToken(
  sessionId: string,
  mint: () => Promise<string | null>,
): Promise<string | null> {
  const hit = tokenCache.get(sessionId);
  if (hit && Date.now() - hit.mintedAt < TOKEN_REUSE_MS) return hit.token;
  const token = await mint();
  if (!token) return null;
  if (tokenCache.size >= TOKEN_CACHE_MAX) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
  tokenCache.set(sessionId, { token, mintedAt: Date.now() });
  return token;
}

export function proxyError(status: number, error: string): NextResponse {
  return NextResponse.json({ error }, { status });
}

// The surface the Flue SDK addresses relative to one conversation URL
// (@flue/sdk HttpClient.url): the conversation itself (GET ?view=history,
// GET ?view=updates, POST to send), /abort, and /attachments/:id. Anything
// else on the Flue server stays unreachable through the proxy.
/**
 * How long a live read may be held before this proxy answers on the
 * runtime's behalf.
 *
 * The streaming protocol offers two live modes and neither survives a
 * serverless proxy. `live=sse` holds the connection open indefinitely; the
 * runtime never ends it. `live=long-poll` holds an idle request for a
 * 30-second window. A serverless host cuts a request at roughly that
 * same 30 seconds, so an idle poll died at the edge as a 504 and SSE died
 * every time as a 500. Neither status is in the stream client's retry list
 * (429 and 503 only), so one idle turn killed the observation for good and
 * the UI sat on "Waiting for..." with the reply already on the server.
 *
 * The protocol also says what a client does at the runtime's own poll
 * timeout: it receives `200 []` with `Stream-Next-Offset` unchanged and
 * `Stream-Up-To-Date: true`, and re-issues the read from that offset. So
 * the proxy ends a held read early with exactly that reply, and the client
 * carries on as if the runtime had timed out. The window sits well under
 * the compute cap, and under the SDK's 90s stale-stream watchdog.
 *
 * This only works for long-poll, so every surface asks for it. An earlier
 * version rewrote `live=sse` to `long-poll` on the way up and answered a
 * JSON body; the SDK's SSE reader takes its offset from `control` events
 * in the body, never from the `Stream-Next-Offset` header, so it never
 * advanced and re-asked the same offset every two seconds forever. The
 * proxy must not change the mode the client believes it is in.
 */
const LIVE_READ_WINDOW_MS = 20_000;

function emptyLiveReply(offset: string | null): Response {
  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store, no-transform",
    "stream-up-to-date": "true",
  });
  if (offset) headers.set("stream-next-offset", offset);
  return new Response("[]", { status: 200, headers });
}

const CONVERSATION_PATHS = [/^$/, /^\/abort$/, /^\/attachments\/[^/]+$/];

// Request headers that carry protocol meaning for Flue or durable streams.
// Cookies and the caller's own authorization never cross over.
const FORWARDED_REQUEST_HEADERS = new Set([
  "accept",
  "content-type",
  "cache-control",
  "if-none-match",
  "last-event-id",
]);

// Hop-by-hop and transport headers that no longer describe the body we send
// (fetch has already decoded any content-encoding), plus CORS headers Flue
// may add: the proxy is same-origin, so they must not leak through.
const DROPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "set-cookie",
]);

export interface ProxyConversationOptions {
  upstream: FlueUpstream;
  // Where the agent's routes are mounted on the Flue server, e.g. "/agents/assessment-builder".
  agentPath: string;
  conversationId: string;
  // The proxied conversation URL as the browser sees it (path only).
  publicConversationPath: string;
  // Catch-all segments after the conversation id.
  subpath: string[];
  // Attached to every send. Flue records initialData only when the send
  // creates the conversation and ignores it afterwards, so this is how the
  // server seeds a conversation's first turn without trusting the browser.
  initialData?: unknown;
  /**
   * Called once Flue has admitted a send, with the submission it became:
   * for a host that keeps its own record of the send (who sent it). A
   * failure here is logged and never fails the send.
   */
  onSendAdmitted?: (submissionId: string) => Promise<void>;
}

export async function proxyFlueConversation(
  req: NextRequest,
  options: ProxyConversationOptions
): Promise<Response> {
  const subpath = options.subpath.length
    ? `/${options.subpath.map(encodeURIComponent).join("/")}`
    : "";
  if (!CONVERSATION_PATHS.some((pattern) => pattern.test(subpath))) {
    return proxyError(404, "not_found");
  }
  if (req.method !== "GET" && req.method !== "POST") {
    return proxyError(405, "method_not_allowed");
  }

  const upstreamConversation = `${options.upstream.url}${options.agentPath}/${encodeURIComponent(
    options.conversationId
  )}`;
  const target = new URL(`${upstreamConversation}${subpath}`);
  target.search = req.nextUrl.search;
  const liveRead = req.method === "GET" && target.searchParams.get("view") === "updates" && target.searchParams.has("live");

  const headers = new Headers();
  for (const [name, value] of req.headers) {
    if (FORWARDED_REQUEST_HEADERS.has(name) || name.startsWith("stream-")) {
      headers.set(name, value);
    }
  }
  if (options.upstream.token) {
    headers.set("authorization", `Bearer ${options.upstream.token}`);
  }
  // localtunnel serves an interstitial page without this (dev tunnels).
  headers.set("bypass-tunnel-reminder", "1");

  // A live read is raced against the platform's request budget. When the
  // window wins, the client gets the same empty reply the runtime sends at
  // its own poll timeout, and re-issues from the offset it already holds.
  // Composed by hand rather than AbortSignal.any: that needs Node 20.3+,
  // and a host may run an older one.
  const controller = new AbortController();
  let windowTimer: ReturnType<typeof setTimeout> | undefined;
  let windowHit = false;
  if (liveRead) {
    windowTimer = setTimeout(() => {
      windowHit = true;
      controller.abort();
    }, LIVE_READ_WINDOW_MS);
  }
  req.signal.addEventListener("abort", () => controller.abort(), { once: true });
  const signal = controller.signal;

  let res: Response;
  try {
    res = await fetch(target, {
      method: req.method,
      headers,
      body: req.method === "POST" ? await sendBody(req, subpath, options.initialData) : undefined,
      cache: "no-store",
      redirect: "manual",
      // Closing the browser connection tears down the upstream stream too.
      signal,
    });
  } catch (error) {
    if (windowTimer) clearTimeout(windowTimer);
    if (req.signal.aborted) return new Response(null, { status: 499 });
    if (windowHit) return emptyLiveReply(target.searchParams.get("offset"));
    console.error("[flue-proxy] upstream unreachable", target.pathname, error);
    return proxyError(502, "flue_unreachable");
  }

  if (windowTimer) clearTimeout(windowTimer);

  const responseHeaders = new Headers();
  for (const [name, value] of res.headers) {
    if (DROPPED_RESPONSE_HEADERS.has(name) || name.startsWith("access-control-")) continue;
    responseHeaders.set(name, value);
  }
  // Streams must reach the browser as they are produced.
  responseHeaders.set("cache-control", "no-store, no-transform");
  responseHeaders.set("x-accel-buffering", "no");

  // A send admission carries an absolute streamUrl on Flue's own origin.
  // Rewrite it onto this proxy so the SDK's read()/wait() paths keep going
  // through the authorized route instead of straight at Flue.
  if (
    req.method === "POST" &&
    subpath === "" &&
    (res.headers.get("content-type") ?? "").includes("application/json")
  ) {
    const publicConversation = new URL(options.publicConversationPath, publicOrigin(req)).toString();
    const admitted = await res.text();
    if (res.ok && options.onSendAdmitted) {
      const submissionId = admittedSubmissionId(admitted);
      if (submissionId) {
        await options.onSendAdmitted(submissionId).catch((error) =>
          console.error("[flue-proxy] could not record the send", error)
        );
      }
    }
    const body = rewriteStreamUrl(admitted, upstreamConversation, publicConversation);
    return new Response(body, { status: res.status, headers: responseHeaders });
  }

  if (req.method === "GET" && subpath === "" && target.searchParams.get("view") === "history" && res.ok) {
    const body = await historyWithinBudget(res, target, headers, signal);
    return new Response(body, { status: res.status, headers: responseHeaders });
  }

  return new Response(res.body, { status: res.status, headers: responseHeaders });
}

/**
 * The most a page of history may weigh, in characters of JSON. A
 * serverless host refuses a response over 6 MB with a 413, and the page then
 * has no history at all: the builder's chat sat empty and took no messages
 * once its last 50 turns passed that (a builder turn is one message of a
 * hundred parts, thinking and tool calls, often 200 KB).
 */
export const HISTORY_BYTE_BUDGET = 4_000_000;

/**
 * A history page as Flue sent it, or, when it is over the budget, the
 * newest messages that fit: asked for again with half the limit until it
 * fits. The page's `before` cursor then points at the first message left
 * out, so the chat loads the rest as older pages, as it already does.
 */
async function historyWithinBudget(
  first: Response,
  target: URL,
  headers: Headers,
  signal: AbortSignal
): Promise<string> {
  let body = await first.text();
  let limit = Number(target.searchParams.get("limit")) || 50;
  while (body.length > HISTORY_BYTE_BUDGET && limit > 1) {
    limit = Math.floor(limit / 2);
    const smaller = new URL(target);
    smaller.searchParams.set("limit", String(limit));
    const res = await fetch(smaller, { headers, cache: "no-store", redirect: "manual", signal });
    if (!res.ok) break;
    body = await res.text();
  }
  if (body.length > HISTORY_BYTE_BUDGET) {
    console.error("[flue-proxy] a single history message is over the budget", target.pathname, body.length);
  }
  return body;
}

/** The submission a send was admitted as, from Flue's reply to it. */
function admittedSubmissionId(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    return typeof parsed.submissionId === "string" ? parsed.submissionId : null;
  } catch {
    return null;
  }
}

// The POST body as sent, except that a send to the conversation root gets
// the server's initialData merged in (overriding anything the browser put
// there). The Flue send envelope is the message's fields plus optional
// siblings (initialData, uid, idempotencyKey) in one flat object.
async function sendBody(
  req: NextRequest,
  subpath: string,
  initialData: unknown
): Promise<ArrayBuffer | string> {
  const raw = await req.arrayBuffer();
  if (subpath !== "" || initialData === undefined) return raw;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
    return JSON.stringify({ ...parsed, initialData });
  } catch {
    return raw;
  }
}

/**
 * The origin the browser actually reached us on.
 *
 * `req.nextUrl.origin` is what the server sees, and behind a proxy that is its
 * own address: https://localhost:3000. A stream URL built from
 * it sent the browser to its own machine. The SDK needs an absolute URL
 * (it calls `new URL(streamUrl)`), so the public origin has to be known
 * here, and NEXT_PUBLIC_BASE_APP_URL is the one place it is written down
 * for every deployment. Development leaves it unset, or pointed at the same
 * localhost the request came from, so the fallback still holds there.
 */
function publicOrigin(req: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_BASE_APP_URL?.replace(/\/+$/, "");
  return configured || req.nextUrl.origin;
}

function rewriteStreamUrl(body: string, upstreamConversation: string, publicConversation: string): string {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (typeof parsed.streamUrl !== "string") return body;
    const onProxy = proxiedStreamUrl(parsed.streamUrl, upstreamConversation, publicConversation);
    if (!onProxy) return body;
    parsed.streamUrl = onProxy;
    return JSON.stringify(parsed);
  } catch {
    // Not a JSON envelope; pass it through unchanged.
  }
  return body;
}

/**
 * Move a send admission's absolute streamUrl onto this proxy.
 *
 * Matching used to be `startsWith` on the whole URL, which held only while
 * both sides agreed on the scheme. Behind a TLS terminator they do not:
 * Railway forwards plain http, so Flue builds `http://host/...` while
 * FLUE_EVAL_URL is `https://host`. The prefix missed, the URL went to the
 * browser untouched, and the SDK tried to stream straight from Flue - mixed
 * content on an https page, and without the bearer token the proxy holds.
 * In development both sides are http://localhost, so it always matched.
 *
 * The scheme is therefore the one part deliberately ignored. Host and path
 * still have to match, so a URL pointing anywhere else is left alone.
 */
function proxiedStreamUrl(
  streamUrl: string,
  upstreamConversation: string,
  publicConversation: string,
): string | null {
  try {
    const got = new URL(streamUrl);
    const want = new URL(upstreamConversation);
    if (got.host !== want.host) return null;
    if (!got.pathname.startsWith(want.pathname)) return null;
    return `${publicConversation}${got.pathname.slice(want.pathname.length)}${got.search}`;
  } catch {
    return null;
  }
}
