// TinyFish's Search, Fetch and Agent APIs (https://docs.tinyfish.ai/): how
// a mate reads the web, and does hands-off work on public sites, without
// turning its computer on. The key lives on this
// host only and never enters a sandbox.
//
// Search and Fetch are free within a daily allowance, then billed from a
// TinyFish wallet (402 once it is empty), as published on 2026-10-19:
// - Search: 12,000 requests a day, 30 requests a minute.
// - Fetch: 1,000 URLs a day, 150 URLs a minute.
// Both allowances reset at 00:00 UTC. The Agent is metered from the first
// step (AGENT_USD_PER_STEP).

const SEARCH_URL = "https://api.search.tinyfish.ai";
const FETCH_URL = "https://api.fetch.tinyfish.ai";
const AGENT_URL = "https://agent.tinyfish.ai/v1";
const TIMEOUT_MS = 20_000;
// Each page's own limit, under the call's: a slow page comes back as that
// page's timeout beside the others, not as the whole batch failing. A
// first fetch of a heavy site (Travel Weekly, 97k characters) took longer
// than 20 s on 2026-10-19 and the same three pages under 2 s a minute later.
const PAGE_TIMEOUT_MS = 15_000;
/** Fetch takes at most this many URLs per request. */
export const MAX_FETCH_URLS = 10;

/** Whether the tools that need TinyFish can be offered at all: the rollout switch. */
export function tinyfishEnabled(): boolean {
  return Boolean(process.env.TINYFISH_API_KEY);
}

export type TinyFishErrorKind = "auth" | "rate_limit" | "balance" | "unavailable" | "bad_request";

/** Anything that kept a call from answering, in words the model can pass on. */
export class TinyFishError extends Error {
  constructor(
    readonly kind: TinyFishErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "TinyFishError";
  }
}

export interface SearchOptions {
  includeDomains?: string[];
  excludeDomains?: string[];
  /** A country code: US, GB, FR. */
  location?: string;
  /** A language code: en, fr, de. */
  language?: string;
  /** From 0, at most 10. */
  page?: number;
}

export interface SearchResult {
  position: number;
  title: string;
  url: string;
  snippet: string;
  siteName?: string;
  date?: string;
}

export interface FetchedPage {
  url: string;
  finalUrl: string;
  title: string | null;
  /** The page as Markdown. */
  text: string;
}

export interface FetchFailure {
  url: string;
  /** TinyFish's code for it: bot_blocked, timeout, login_required, ... */
  error: string;
}

export interface FetchOutcome {
  pages: FetchedPage[];
  failures: FetchFailure[];
}

/** The status an answer came back with, as the kind of failure it is. */
export function errorKind(status: number): TinyFishErrorKind {
  if (status === 401) return "auth";
  if (status === 402) return "balance";
  if (status === 429) return "rate_limit";
  // 403 is an upstream refusal on Search, 404 an API that is not there.
  if (status >= 500 || status === 403 || status === 404) return "unavailable";
  return "bad_request";
}

const KIND_MESSAGE: Record<TinyFishErrorKind, string> = {
  auth: "TinyFish refused the API key",
  balance: "TinyFish's free daily allowance is used up and its wallet is empty",
  rate_limit: "TinyFish is rate limiting requests right now",
  unavailable: "TinyFish is unavailable right now",
  bad_request: "TinyFish rejected the request",
};

/** One request and its answer, or the TinyFishError that kept it from answering. */
async function send<T>(request: (signal: AbortSignal, key: string) => Promise<Response>): Promise<T> {
  const key = process.env.TINYFISH_API_KEY;
  if (!key) throw new TinyFishError("auth", "TINYFISH_API_KEY is not set");
  let response: Response;
  try {
    response = await request(AbortSignal.timeout(TIMEOUT_MS), key);
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new TinyFishError("unavailable", timedOut ? `TinyFish did not answer within ${TIMEOUT_MS / 1000} s` : "TinyFish could not be reached");
  }
  if (!response.ok) throw await failure(response);
  return (await response.json()) as T;
}

/** A refused answer as the kind of failure it is, with TinyFish's own words. */
async function failure(response: Response): Promise<TinyFishError> {
  const kindOf = errorKind(response.status);
  const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  const detail = body?.error?.message;
  return new TinyFishError(kindOf, `${KIND_MESSAGE[kindOf]} (HTTP ${response.status}${detail ? `: ${detail}` : ""})`);
}

const errorOutcome = (error: unknown) => `error ${error instanceof TinyFishError ? error.kind : "unknown"}`;

async function call<T>(
  kind: "search" | "fetch",
  request: (signal: AbortSignal, key: string) => Promise<Response>,
  measure: (body: T) => string,
): Promise<T> {
  const started = Date.now();
  const log = (outcome: string) => console.log(`[tinyfish] ${kind} ${Date.now() - started}ms ${outcome}`);
  try {
    const body = await send<T>(request);
    log(measure(body));
    return body;
  } catch (error) {
    log(errorOutcome(error));
    throw error;
  }
}

interface SearchBody {
  results?: {
    position?: number;
    title?: string;
    url?: string;
    snippet?: string;
    site_name?: string;
    date?: string;
  }[];
}

/** Ranked results for a query, about ten a page. */
export async function search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
  const params = new URLSearchParams({ query });
  if (options.includeDomains?.length) params.set("include_domains", options.includeDomains.join(","));
  if (options.excludeDomains?.length) params.set("exclude_domains", options.excludeDomains.join(","));
  if (options.location) params.set("location", options.location);
  if (options.language) params.set("language", options.language);
  if (options.page !== undefined) params.set("page", String(options.page));
  const body = await call<SearchBody>(
    "search",
    (signal, key) => fetch(`${SEARCH_URL}?${params}`, { headers: { "X-API-Key": key }, signal }),
    (b) => `${b.results?.length ?? 0} results`,
  );
  return (body.results ?? []).flatMap((r, i) =>
    r.url
      ? [{
          position: r.position ?? i + 1,
          title: r.title ?? r.url,
          url: r.url,
          snippet: r.snippet ?? "",
          ...(r.site_name ? { siteName: r.site_name } : {}),
          ...(r.date ? { date: r.date } : {}),
        }]
      : [],
  );
}

interface FetchBody {
  results?: { url?: string; final_url?: string; title?: string | null; text?: string | null }[];
  errors?: { url?: string; error?: string }[];
}

/** Up to ten pages, rendered and returned as Markdown; a page that failed fails alone. */
export async function fetchPages(urls: string[]): Promise<FetchOutcome> {
  if (urls.length === 0) throw new TinyFishError("bad_request", "Give at least one URL");
  if (urls.length > MAX_FETCH_URLS) throw new TinyFishError("bad_request", `TinyFish fetches at most ${MAX_FETCH_URLS} URLs at a time`);
  const body = await call<FetchBody>(
    "fetch",
    (signal, key) =>
      fetch(FETCH_URL, {
        method: "POST",
        headers: { "X-API-Key": key, "content-type": "application/json" },
        body: JSON.stringify({ urls, format: "markdown", per_url_timeout_ms: PAGE_TIMEOUT_MS }),
        signal,
      }),
    (b) =>
      `${b.results?.length ?? 0} pages, ${(b.results ?? []).reduce((sum, r) => sum + (r.text?.length ?? 0), 0)} chars` +
      (b.errors?.length ? `, ${b.errors.length} failed` : ""),
  );
  return {
    pages: (body.results ?? []).map((r) => ({
      url: r.url ?? "",
      finalUrl: r.final_url ?? r.url ?? "",
      title: r.title ?? null,
      text: r.text ?? "",
    })),
    failures: (body.errors ?? []).map((e) => ({ url: e.url ?? "", error: e.error ?? "failed" })),
  };
}

// ---- the Agent: a goal worked through in TinyFish's own browser ------------

/** USD per step, the Agent's published rate (and the wallet's, 2026-10-19). */
export const AGENT_USD_PER_STEP = 0.016;
/** Steps a run may take before it is cancelled. */
export const DEFAULT_MAX_STEPS = 40;
/** How long a whole run may take. */
export const TASK_TIMEOUT_MS = 5 * 60_000;
const POLL_MS = 3_000;
/** How long to wait for TinyFish's step count once a run has answered. */
const BILLING_WAIT_MS = 60_000;

export interface TaskOptions {
  /** A JSON schema for the answer (type, properties, items, required; TinyFish refuses "description"). */
  outputSchema?: Record<string, unknown>;
  maxSteps?: number;
  /** The tool call's: when the owner stops the mate, the run is cancelled too. */
  signal?: AbortSignal;
  /** For tests: how often the run is read, and how long it may take. */
  pollMs?: number;
  timeoutMs?: number;
}

export interface TaskOutcome {
  runId: string;
  /** How it ended: TinyFish's status, or ours when we stopped it. */
  status: "completed" | "failed" | "cancelled" | "step_cap" | "timeout" | "stopped";
  /** What each step did, in TinyFish's words, as the run reported them. */
  actions: string[];
  finalUrl: string | null;
  /** The answer: text, or the structured output the schema asked for. */
  answer: unknown;
  error: string | null;
  /** Set when TinyFish said a login or a bot wall is what stopped it. */
  wall: "auth_wall" | "bot_challenge" | null;
  durationMs: number;
  /**
   * What TinyFish bills: its own step count, which its run object carries
   * some seconds after the answer arrives (the steps seen, if it never does).
   */
  billed: Promise<{ steps: number; costUsd: number }>;
}

interface RunBody {
  run_id?: string;
  status?: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  num_of_steps?: number | null;
  result?: Record<string, unknown> | null;
  error?: { message?: string; category?: string; profile_hint?: { reason?: string } } | null;
  profile_hint?: { reason?: string } | null;
  steps?: { action?: string | null }[];
}

/** What the run's event stream sends: STARTED, PROGRESS per step, COMPLETE, and heartbeats. */
interface RunEvent {
  type?: string;
  run_id?: string;
  purpose?: string;
  status?: "COMPLETED" | "FAILED" | "CANCELLED";
  result?: Record<string, unknown> | null;
  error?: string;
  profile_hint?: { reason?: string };
}

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

/**
 * The answer wrapped beside the URL the run ended on: the run object
 * names no final page, so the agent is asked for it as part of the output.
 */
function wrappedSchema(answer: Record<string, unknown> | undefined) {
  return {
    type: "object",
    properties: { answer: answer ?? { type: "string" }, final_url: { type: "string" } },
    required: ["answer", "final_url"],
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const costOf = (steps: number) => Math.round(steps * AGENT_USD_PER_STEP * 1_000_000) / 1_000_000;

/** Each server-sent event's JSON, as it arrives. */
async function* runEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<RunEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n");
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const data = buffer
        .slice(0, end)
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n");
      buffer = buffer.slice(end + 2);
      if (!data) continue;
      try {
        yield JSON.parse(data) as RunEvent;
      } catch {
        // Not JSON: skipped.
      }
    }
  }
}

/**
 * One Agent run, followed on its event stream (`/automation/run-sse`),
 * which says a run is done the moment it is: the run object said so 10 to
 * 30 s later on 2026-10-19, so reading it every few seconds cost every task
 * that much. Should the stream drop, the run is read until it ends instead.
 * TinyFish's own max_steps is a beta that not every account is in
 * (403), so the cap is ours: the run is cancelled once it has
 * reported more than `maxSteps` steps, at the overall timeout, or when the
 * tool call is stopped, so a run nobody waits for is not left spending. A
 * step or two can land before the cancel does. TinyFish states no cost, so
 * it is the billed steps at the rate.
 */
export async function runTask(goal: string, url: string, options: TaskOptions = {}): Promise<TaskOutcome> {
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const timeoutMs = options.timeoutMs ?? TASK_TIMEOUT_MS;
  const pollMs = options.pollMs ?? POLL_MS;
  const started = Date.now();
  const log = (outcome: string) => console.log(`[tinyfish] task ${Date.now() - started}ms ${outcome}`);
  const json = (method: "GET" | "POST", path: string) => (signal: AbortSignal, key: string) =>
    fetch(`${AGENT_URL}${path}`, { method, headers: { "X-API-Key": key }, signal });

  let stopped: "step_cap" | "timeout" | "stopped" | null = null;
  const stream = new AbortController();
  const stop = (why: NonNullable<typeof stopped>) => {
    stopped ??= why;
    stream.abort();
  };
  const deadline = setTimeout(() => stop("timeout"), timeoutMs);
  const onAbort = () => stop("stopped");
  options.signal?.addEventListener("abort", onAbort, { once: true });

  let runId: string | null = null;
  const actions: string[] = [];
  let complete: RunEvent | null = null;
  try {
    const key = process.env.TINYFISH_API_KEY;
    if (!key) throw new TinyFishError("auth", "TINYFISH_API_KEY is not set");
    if (options.signal?.aborted) throw new TinyFishError("bad_request", "The task was stopped before it started");
    let response: Response;
    try {
      response = await fetch(`${AGENT_URL}/automation/run-sse`, {
        method: "POST",
        headers: { "X-API-Key": key, "content-type": "application/json" },
        body: JSON.stringify({
          url,
          goal,
          output_schema: wrappedSchema(options.outputSchema),
          // TinyFish's own clock as a backstop to ours.
          agent_config: { max_duration_seconds: Math.ceil(timeoutMs / 1000) },
        }),
        signal: stream.signal,
      });
    } catch {
      throw new TinyFishError("unavailable", "TinyFish could not be reached");
    }
    if (!response.ok) throw await failure(response);
    try {
      for await (const event of runEvents(response.body ?? new ReadableStream())) {
        if (event.type === "STARTED" && event.run_id) runId = event.run_id;
        else if (event.type === "PROGRESS") {
          actions.push(event.purpose ?? "");
          if (actions.length > maxSteps) stop("step_cap");
        } else if (event.type === "COMPLETE") {
          complete = event;
          break;
        }
      }
    } catch {
      // Stopped by us, or the stream dropped: the run is read below.
    }
    if (!runId) throw new TinyFishError("unavailable", "TinyFish did not start the run");
  } catch (error) {
    clearTimeout(deadline);
    options.signal?.removeEventListener("abort", onAbort);
    log(errorOutcome(error));
    throw error;
  }

  const id = runId;
  const read = () => send<RunBody>(json("GET", `/runs/${encodeURIComponent(id)}?screenshots=none`));
  let run: RunBody | null = null;
  if (!complete && !stopped) {
    // The stream dropped with the run still going: read it until it ends.
    while (!stopped) {
      await sleep(pollMs);
      run = await read().catch((error: unknown) => {
        if (error instanceof TinyFishError && error.kind === "auth") throw error;
        return run;
      });
      if (TERMINAL.has(run?.status ?? "")) break;
      if ((run?.steps?.length ?? 0) > maxSteps) stopped = "step_cap";
    }
  }
  clearTimeout(deadline);
  options.signal?.removeEventListener("abort", onAbort);
  if (stopped) {
    await send(json("POST", `/runs/${encodeURIComponent(id)}/cancel`)).catch(() => undefined);
    run = await read().catch(() => run);
  }

  const result = complete ? (complete.result ?? null) : (run?.result ?? null);
  const status = complete?.status ?? run?.status;
  const hint = complete ? complete.profile_hint?.reason : (run?.error?.profile_hint?.reason ?? run?.profile_hint?.reason);
  const seen = Math.max(actions.length, run?.steps?.length ?? 0);
  const durationMs = Date.now() - started;
  const outcome: Omit<TaskOutcome, "billed"> = {
    runId: id,
    status: stopped ?? (status === "COMPLETED" ? "completed" : status === "FAILED" ? "failed" : "cancelled"),
    actions: actions.length > 0 ? actions : (run?.steps ?? []).flatMap((s) => (s.action ? [s.action] : [])),
    finalUrl: typeof result?.final_url === "string" ? result.final_url : null,
    answer: result && "answer" in result ? result.answer : result,
    error: (complete ? complete.error : run?.error?.message) ?? null,
    wall: hint === "auth_wall" || hint === "bot_challenge" ? hint : null,
    durationMs,
  };

  // The step count lands on the run object after the answer; the answer
  // does not wait for it.
  const billed = (async () => {
    let steps = run && TERMINAL.has(run.status ?? "") ? run.num_of_steps : null;
    for (let waited = 0; steps == null && waited < BILLING_WAIT_MS; waited += pollMs) {
      await sleep(pollMs);
      const latest = await read().catch(() => null);
      if (latest && TERMINAL.has(latest.status ?? "")) steps = latest.num_of_steps;
    }
    const counted = steps ?? seen;
    console.log(`[tinyfish] task ${durationMs}ms ${counted} steps ${outcome.status} $${costOf(counted).toFixed(3)}${steps == null ? " (steps seen)" : ""}`);
    return { steps: counted, costUsd: costOf(counted) };
  })();
  return { ...outcome, billed };
}
