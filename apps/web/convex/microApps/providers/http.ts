// The one way the providers make an HTTP call: a timeout, a single retry
// on 429 or 5xx (or on no response at all), and errors whose text has been
// stripped of anything that could be a credential. Default Convex runtime:
// only `fetch`, `AbortController` and `setTimeout`.

import { ProviderError, type ProviderName } from "./types";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_RETRY_DELAY_MS = 1_000;
// A Retry-After longer than this is not waited for; the second attempt goes
// at this delay and, if refused again, the caller sees the 429.
const MAX_RETRY_DELAY_MS = 5_000;

export type HttpOptions = {
  timeoutMs?: number;
  retryDelayMs?: number;
};

export type HttpRequest = {
  provider: ProviderName;
  operation: string;
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  url: string;
  headers?: Record<string, string>;
  // An object is sent as JSON; a string as is.
  body?: unknown;
  // Statuses the caller handles itself (e.g. 404 on a lookup) instead of
  // getting a ProviderError.
  allow?: number[];
  // Values to scrub from any error text on top of the generic patterns,
  // e.g. the API token itself.
  secrets?: Array<string | undefined>;
};

export type HttpResponse = {
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryable(status: number): boolean {
  return status === 429 || status >= 500;
}

function retryDelay(res: Response | null, fallback: number): number {
  const header = res?.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  }
  return Math.min(fallback, MAX_RETRY_DELAY_MS);
}

export async function httpRequest(req: HttpRequest, options: HttpOptions = {}): Promise<HttpResponse> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const delayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const headers: Record<string, string> = { ...(req.headers ?? {}) };
  let body: string | undefined;
  if (req.body !== undefined) {
    if (typeof req.body === "string") {
      body = req.body;
    } else {
      body = JSON.stringify(req.body);
      if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/json";
      }
    }
  }

  const attempt = async (): Promise<{ res: Response | null; failure: string | null }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(req.url, { method: req.method, headers, body, signal: controller.signal });
      return { res, failure: null };
    } catch (err) {
      const aborted = controller.signal.aborted;
      return { res: null, failure: aborted ? `no answer within ${timeoutMs} ms` : `request failed: ${errorText(err)}` };
    } finally {
      clearTimeout(timer);
    }
  };

  let { res, failure } = await attempt();
  if (!res || retryable(res.status)) {
    // Drain the first body so the connection is released before retrying.
    if (res) await res.text().catch(() => "");
    await sleep(retryDelay(res, delayMs));
    ({ res, failure } = await attempt());
  }

  if (!res) {
    throw new ProviderError({
      provider: req.provider,
      operation: req.operation,
      status: 0,
      message: redact(failure ?? "request failed", req.secrets),
    });
  }

  const text = await res.text().catch(() => "");
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (res.status >= 400 && !(req.allow ?? []).includes(res.status)) {
    throw new ProviderError({
      provider: req.provider,
      operation: req.operation,
      status: res.status,
      message: redact(`HTTP ${res.status}: ${vendorMessage(json, text)}`, req.secrets),
    });
  }
  return { status: res.status, headers: res.headers, text, json };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// The vendor's own words, from whichever field it uses: Fly `error`,
// Neon `message`, Cloudflare `errors[].message`, S3 XML `<Message>`.
function vendorMessage(json: unknown, text: string): string {
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    if (typeof o.error === "string") return o.error;
    if (typeof o.message === "string") return o.message;
    if (Array.isArray(o.errors)) {
      const parts = o.errors
        .map((e) => (e && typeof e === "object" ? (e as Record<string, unknown>).message : null))
        .filter((m): m is string => typeof m === "string");
      if (parts.length) return parts.join("; ");
    }
  }
  const xml = /<Message>([^<]*)<\/Message>/.exec(text);
  if (xml) return xml[1];
  return text.slice(0, 300) || "no details";
}

const PATTERNS: Array<[RegExp, string]> = [
  // Connection strings, any scheme with user:password@.
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@"']*:[^\s@"']*@[^\s"']*/gi, "[redacted-uri]"],
  // Authorization schemes and Fly macaroons.
  [/\b(Bearer|FlyV1|Basic)\s+[^\s"',]+/g, "$1 [redacted]"],
  [/\bfm[12]_[A-Za-z0-9_+/=-]+/g, "[redacted]"],
  // JSON or query fields that name a secret.
  [
    /("?(?:password|secret|token|secretAccessKey|secret_access_key|sessionToken|session_token|accessKeyId|access_key_id|api_key|apiKey|connection_uri|uri|value)"?\s*[:=]\s*)("[^"]*"|[^\s,&}]+)/gi,
    '$1"[redacted]"',
  ],
  // Presigned URL signatures and session tokens.
  [/(X-Amz-(?:Signature|Security-Token|Credential)=)[^&\s"']+/gi, "$1[redacted]"],
];

// Removes anything that could be a credential from text bound for an
// error message or a log line.
export function redact(text: string, secrets: Array<string | undefined> = []): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  }
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out.length > 500 ? `${out.slice(0, 500)}...` : out;
}

export function providerError(provider: ProviderName, operation: string, message: string, status = 0): ProviderError {
  return new ProviderError({ provider, operation, status, message: redact(message) });
}
