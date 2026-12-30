import { sha256Hex } from "../microApps/access";
import { sameSecret } from "./serverSecret";

// MCP Events by webhook, as ChatGPT's dots take them
// (developers.openai.com/plugins/build/mcp-events): what a subscription is
// called, the callbacks allowed, and the signed POST that verifies one or
// delivers an event. Signing is Standard Webhooks.

/** The one event Casuro has: a task waits. Its data is the task's id and never its brief. */
export const TASK_EVENT = "task.waiting";

const URL_MAX = 2000;
const SECRET_PREFIX = "whsec_";
/** How long a callback may take to answer. */
const TIMEOUT_MS = 10_000;
/** A challenge comes back in far less. */
const ANSWER_MAX = 10_000;
const PRIVATE_NAMES = ["localhost", "local", "internal", "home.arpa"];

const base64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

/** A callback Casuro may call, normalised, or null: https on its usual port, no credentials, and a public host's name rather than an address. */
export function callbackUrlOf(text: string): string | null {
  const url = text.length <= URL_MAX && URL.canParse(text) ? new URL(text) : null;
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const host = url.hostname;
  // The parser has turned every way to write an IPv4 address into four numbers; IPv6 is in brackets.
  const named = host.includes(".") && !host.endsWith(".") && !host.startsWith("[") && !/^[\d.]+$/.test(host);
  if (!named || PRIVATE_NAMES.some((name) => host === name || host.endsWith(`.${name}`))) return null;
  url.hash = "";
  return url.href;
}

/** The key inside a `whsec_` secret, or null when it is not one: base64 of 24 to 64 bytes. */
export function signingKeyOf(secret: string): Uint8Array<ArrayBuffer> | null {
  if (!secret.startsWith(SECRET_PREFIX)) return null;
  try {
    const key = Uint8Array.from(atob(secret.slice(SECRET_PREFIX.length)), (c) => c.charCodeAt(0));
    return key.length >= 24 && key.length <= 64 ? key : null;
  } catch {
    return null;
  }
}

/** The same person, address, event and arguments are the same subscription. The event takes no arguments. */
export async function subscriptionIdOf(ownerId: string, url: string): Promise<string> {
  return `sub_${await sha256Hex(JSON.stringify([ownerId, url, TASK_EVENT, {}]))}`;
}

/** The headers that sign a body, over the very bytes sent. */
export async function signedHeaders(secret: string, id: string, body: string, now = Date.now()): Promise<Record<string, string>> {
  const key = signingKeyOf(secret);
  if (!key) throw new Error("not a signing secret");
  const timestamp = String(Math.floor(now / 1000));
  const hmac = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", hmac, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${base64(new Uint8Array(digest))}` };
}

export interface Callback {
  subscriptionId: string;
  url: string;
  secret: string;
}

async function post({ subscriptionId, url, secret }: Callback, id: string, message: object, fetcher: typeof fetch, signal: AbortSignal): Promise<Response> {
  const body = JSON.stringify(message);
  return await fetcher(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-MCP-Subscription-Id": subscriptionId, ...(await signedHeaders(secret, id, body)) },
    body,
    // Never followed, so it cannot lead to an address that was not checked.
    redirect: "manual",
    signal,
  });
}

const timedOut = (error: unknown): boolean => error instanceof Error && error.name === "TimeoutError";

/** A call and the reading of its answer, in the time given. The clock is ours: how a fetch says it was cut off differs between runtimes. */
async function inTime<T>(ms: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error("no answer in time"), { name: "TimeoutError" }));
      stop.abort();
    }, ms);
  });
  try {
    return await Promise.race([call(stop.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The start of an answer, so a long one is not read to its end. */
async function startOf(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  while (text.length <= ANSWER_MAX) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return "";
}

/** Whether whoever answers at a callback holds its secret and wants the events: it must send a random value back. */
export async function verifyCallback(callback: Callback, fetcher: typeof fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<"ok" | "challenge_failed" | "timeout"> {
  const challenge = crypto.randomUUID();
  try {
    const text = await inTime(timeoutMs, async (signal) => {
      const response = await post(callback, `msg_verification_${crypto.randomUUID()}`, { type: "verification", challenge }, fetcher, signal);
      return response.ok ? await startOf(response) : null;
    });
    if (text === null) return "challenge_failed";
    const answer: unknown = JSON.parse(text);
    const echoed = answer && typeof answer === "object" && "challenge" in answer ? answer.challenge : null;
    return typeof echoed === "string" && sameSecret(echoed, challenge) ? "ok" : "challenge_failed";
  } catch (error) {
    return timedOut(error) ? "timeout" : "challenge_failed";
  }
}

/** One delivery of an event. The status is safe to log and show. A retry keeps the event's id and is signed anew. `gone`: the callback is no more. */
export async function deliverTask(
  callback: Callback,
  event: { id: string; taskId: string; at: number },
  fetcher: typeof fetch = fetch,
): Promise<{ kind: "accepted" | "retry" | "refused"; status: string; gone?: boolean }> {
  const message = { eventId: event.id, name: TASK_EVENT, timestamp: new Date(event.at).toISOString(), data: { task_id: event.taskId }, cursor: null };
  try {
    const { ok, status } = await inTime(TIMEOUT_MS, (signal) => post(callback, event.id, message, fetcher, signal));
    return { kind: ok ? "accepted" : passes(status) ? "retry" : "refused", status: `HTTP ${status}`, gone: status === 410 };
  } catch (error) {
    return failedToCall(error);
  }
}

/** Whether a call answered with this status may work a little later. */
export const passes = (status: number): boolean => status === 408 || status === 425 || status === 429 || status >= 500;

/** A call that got no answer at all. */
export const failedToCall = (error: unknown): { kind: "retry"; status: string } => ({ kind: "retry", status: timedOut(error) ? "no answer in time" : "could not connect" });
