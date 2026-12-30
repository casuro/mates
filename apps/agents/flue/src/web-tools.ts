// A mate's web_search, web_fetch and web_task: reading the web, and doing
// hands-off work on public sites, with the computer off. Search goes to
// Exa (./exa.ts) when its key is set, since its results carry the passages
// that bear on the query; without it, and for reading pages and hands-off
// tasks, TinyFish (./tinyfish.ts). The computer and its browser stay for
// signed-in sites and for anything the owner watches.

import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import {
  AGENT_USD_PER_STEP,
  DEFAULT_MAX_STEPS,
  MAX_FETCH_URLS,
  TinyFishError,
  fetchPages,
  runTask,
  search,
  tinyfishEnabled,
  type FetchOutcome,
  type SearchResult,
  type TaskOutcome,
} from "./tinyfish";
import { ExaError, SEARCH_CATEGORIES, exaEnabled, exaSearch, isWalled, type ExaResult } from "./exa";
import { creditsOf } from "./credits";

/** Characters of one page the model is handed; the rest is cut with a note. */
export const PAGE_CHARS = 12_000;
const SNIPPET_CHARS = 300;
/** Characters of an Exa result's passages the model is handed: they are the page's own words on the query, worth more room than a snippet. */
const PASSAGE_CHARS = 900;
const TITLE_CHARS = 150;

/** One web call, for the cost ledger: who ran it, what ran, how much of it, what it cost, and whether it failed. */
export interface WebCall {
  provider: "tinyfish" | "exa";
  siteKey: "mates.web_search" | "mates.web_fetch" | "mates.web_task";
  model: "search" | "fetch" | "agent";
  unit: "requests" | "urls" | "steps";
  quantity: number;
  /** The ledger row's key: given when the spend gate already opened the row. */
  callId?: string;
  /** USD; TinyFish's search and fetch are free within its allowance. Absent when the provider did not say. */
  costUsd?: number;
  /** True when costUsd is the provider's own figure for this call (Exa's costDollars). */
  costIsProviderReported?: boolean;
  error?: string;
}

/** Searches and page reads one turn may make, its helpers' included. */
export const TURN_WEB_BUDGET = { searches: 40, pages: 40 } as const;

/**
 * What is left of a turn's searches and page reads. One budget is shared by
 * the mate and every helper it launches, so a turn's research is bounded
 * however many helpers it fans out to.
 */
export interface WebBudget {
  /** Takes up to `wanted` of a kind; answers how many were granted. */
  take(kind: keyof typeof TURN_WEB_BUDGET, wanted: number): number;
  left(kind: keyof typeof TURN_WEB_BUDGET): number;
  /** A new turn: everything is available again. */
  reset(): void;
}

export function webBudget(limits: { searches: number; pages: number } = TURN_WEB_BUDGET): WebBudget {
  const spent = { searches: 0, pages: 0 };
  return {
    take(kind, wanted) {
      const granted = Math.max(0, Math.min(wanted, limits[kind] - spent[kind]));
      spent[kind] += granted;
      return granted;
    },
    left: (kind) => limits[kind] - spent[kind],
    reset() {
      spent.searches = 0;
      spent.pages = 0;
    },
  };
}

/** Said under a result once a turn is running low, so the model paces itself. */
const LOW = 10;
const leftNote = (budget: WebBudget | undefined, kind: keyof typeof TURN_WEB_BUDGET) => {
  const left = budget?.left(kind);
  if (left === undefined || left > LOW) return "";
  const what = kind === "searches" ? (left === 1 ? "search" : "searches") : left === 1 ? "page read" : "page reads";
  return `\n\n(${left} ${what} left this turn)`;
};

/** Whether a metered call may go ahead: null, or the reason it may not. */
export type SpendGate = (call: { callId: string; siteKey: WebCall["siteKey"]; maxCostUsd: number }) => Promise<string | null>;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
};

/** A result list the model can scan: rank, title, URL and a short snippet each. */
export function formatSearch(query: string, results: SearchResult[]): string {
  if (results.length === 0) return `No results for "${query}". Try other words, or fewer filters.`;
  return results
    .map((r) => {
      const meta = [r.siteName, r.date].filter(Boolean).join(", ");
      return `${r.position}. ${clip(r.title, TITLE_CHARS)}${meta ? ` (${meta})` : ""}\n   ${r.url}\n   ${clip(r.snippet, SNIPPET_CHARS)}`;
    })
    .join("\n");
}

/** Exa's results the model can scan: rank, title, date, URL and the passages that bear on the query. */
export function formatPassages(query: string, results: ExaResult[]): string {
  if (results.length === 0) return `No results for "${query}". Try other words, or fewer filters.`;
  return results
    .map((r, i) =>
      [
        `${i + 1}. ${clip(r.title, TITLE_CHARS)}${r.date ? ` (${r.date})` : ""}`,
        `   ${r.url}${isWalled(r.url) ? "  [behind a login: web_fetch cannot read it]" : ""}`,
        ...(r.snippet ? [`   ${clip(r.snippet, PASSAGE_CHARS)}`] : []),
      ].join("\n"),
    )
    .join("\n");
}

/** Each page as its title, final URL and Markdown, clipped; then each URL that failed. */
export function formatPages({ pages, failures }: FetchOutcome): string {
  const read = pages.map((page) => {
    const clipped = page.text.length > PAGE_CHARS;
    const text = clipped ? page.text.slice(0, PAGE_CHARS) : page.text;
    return [
      `## ${page.title?.trim() || page.finalUrl}`,
      `URL: ${page.finalUrl}`,
      "",
      text.trim() || "(the page had no readable text)",
      ...(clipped ? ["", `[Clipped: showing ${PAGE_CHARS.toLocaleString("en-US")} of ${page.text.length.toLocaleString("en-US")} characters.]`] : []),
    ].join("\n");
  });
  const failed = failures.map((f) => `## Could not read ${f.url}\n${f.error.replace(/_/g, " ")}`);
  return [...read, ...failed].join("\n\n---\n\n") || "Nothing came back for those URLs.";
}

// What the model is told when the web itself failed: the reason, and the
// way on that does not pretend.
const failedCall = (error: unknown) =>
  new Error(
    `${error instanceof Error ? error.message : String(error)}. Tell your owner the web tools failed and why, and offer to look on your computer instead; do not answer as if you had read the web.`,
  );

const domains = v.optional(v.array(v.pipe(v.string(), v.minLength(3))));

/** A run's cost as it is said: "320 credits". */
const credits = (usd: number) => `${creditsOf(usd)} credits`;

/** A run as the model reads it: how it ended, where, what it did, and the answer. */
export function formatTask(outcome: Omit<TaskOutcome, "billed">, maxSteps = DEFAULT_MAX_STEPS): string {
  const ended = {
    completed: "Done",
    failed: `Failed${outcome.error ? `: ${outcome.error}` : ""}`,
    cancelled: "Cancelled by TinyFish",
    step_cap: `Stopped at the ${maxSteps}-step cap before it finished`,
    timeout: "Stopped: it ran past five minutes",
    stopped: "Stopped by your owner",
  }[outcome.status];
  const shown = outcome.actions.slice(-15);
  const answer =
    outcome.answer === null || outcome.answer === undefined || outcome.answer === ""
      ? "(no answer came back)"
      : typeof outcome.answer === "string"
        ? outcome.answer
        : JSON.stringify(outcome.answer, null, 2);
  return [
    `${ended}. ${outcome.actions.length} steps in ${Math.round(outcome.durationMs / 1000)} s, about ${credits(outcome.actions.length * AGENT_USD_PER_STEP)}.`,
    `Ended on: ${outcome.finalUrl ?? "(not reported)"}`,
    ...(outcome.wall === "auth_wall"
      ? ["It hit a login wall: do this on your computer, where your owner's logins are."]
      : outcome.wall === "bot_challenge"
        ? ["The site challenged it as a bot: if your computer's browser has not tried it yet, try it there; if it was blocked there too, tell your owner the site blocked both."]
        : []),
    "",
    `What it did${outcome.actions.length > shown.length ? ` (the last ${shown.length} of ${outcome.actions.length})` : ""}:`,
    ...shown.map((action, i) => `${outcome.actions.length - shown.length + i + 1}. ${clip(action, 160)}`),
    "",
    "Answer:",
    clip(answer, PAGE_CHARS),
  ].join("\n");
}

/** The tools a helper is given: looking things up, and nothing that acts. */
export const RESEARCH_TOOLS = new Set(["web_search", "web_fetch"]);

/**
 * The web tools the keys allow: the keys are the rollout switch. With an
 * Exa key web_search is Exa's; with a TinyFish key web_fetch and web_task
 * exist, and web_search too when there is no Exa key. `record` is told
 * about every call, failed ones too; `gate` is asked before a metered
 * TinyFish run, and its refusal goes to the model as is; `budget` bounds a
 * turn's searches and page reads.
 */
export function webTools({ record, gate, budget, pollMs }: {
  record: (call: WebCall) => void;
  gate: SpendGate;
  budget?: WebBudget;
  /** For tests: how often a web task's run is read. */
  pollMs?: number;
}) {
  const noSearches = "No searches left this turn. Answer with what you have, and say what you could not check.";
  const searchTool = exaEnabled()
    ? defineTool({
        name: "web_search",
        description:
          "Search the web, with your computer off. Returns the results themselves: each page's title, link, date and the passages that bear on your query, so you can often judge from them without opening the page. Use it for anything you need to look up: news, facts, prices, people, companies, where a page is. Optionally narrow to a category (company, people, news, research paper, personal site, financial report), or with includeDomains or excludeDomains (\"reuters.com\"). Read the pages that matter with web_fetch before you rely on them.",
        input: v.object({
          query: v.pipe(v.string(), v.minLength(2), v.maxLength(400)),
          category: v.optional(v.picklist(SEARCH_CATEGORIES)),
          includeDomains: domains,
          excludeDomains: domains,
        }),
        async run({ data: { query, ...options }, signal }) {
          if (budget && budget.take("searches", 1) === 0) return { output: noSearches };
          const call = { provider: "exa", siteKey: "mates.web_search", model: "search", unit: "requests", quantity: 1 } as const;
          try {
            const { results, costUsd } = await exaSearch(query, options, signal);
            record({ ...call, ...(costUsd === undefined ? {} : { costUsd, costIsProviderReported: true }) });
            return { output: `${formatPassages(query, results)}${leftNote(budget, "searches")}` };
          } catch (error) {
            record({ ...call, error: errorText(error) });
            throw failedCall(error);
          }
        },
      })
    : tinyfishEnabled()
      ? defineTool({
          name: "web_search",
          description:
            "Search the web and get the top results (rank, title, URL, snippet) in about a second, with your computer off. Use it for anything you need to look up: news, facts, prices, people, companies, where a page is. Read the pages that matter with web_fetch. Narrow with includeDomains or excludeDomains (\"reuters.com\"), location (a country code, \"US\"), language (\"en\"), and page (0 is the first) for more results.",
          input: v.object({
            query: v.pipe(v.string(), v.minLength(2)),
            includeDomains: domains,
            excludeDomains: domains,
            location: v.optional(v.pipe(v.string(), v.length(2))),
            language: v.optional(v.pipe(v.string(), v.minLength(2), v.maxLength(5))),
            page: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10))),
          }),
          async run({ data: { query, ...options } }) {
            try {
              if (budget && budget.take("searches", 1) === 0) return { output: noSearches };
              const results = await search(query, options);
              record({ provider: "tinyfish", siteKey: "mates.web_search", model: "search", unit: "requests", quantity: 1, costUsd: 0 });
              return { output: `${formatSearch(query, results.slice(0, 10))}${leftNote(budget, "searches")}` };
            } catch (error) {
              record({ provider: "tinyfish", siteKey: "mates.web_search", model: "search", unit: "requests", quantity: 1, costUsd: 0, error: errorText(error) });
              throw failedCall(error);
            }
          },
        })
      : null;
  // Reading pages and hands-off tasks are TinyFish's alone.
  if (!tinyfishEnabled()) return searchTool ? [searchTool] : [];
  return [
    ...(searchTool ? [searchTool] : []),
    defineTool({
      name: "web_fetch",
      description:
        `Open and read web pages by URL, up to ${MAX_FETCH_URLS} at once: each comes back as Markdown (title, final URL, the text) in a few seconds, with your computer off. Works on pages that need JavaScript too. Use it for public pages: one you are asked to read, check or summarize, or one you found with web_search. It sees only what the public sees: anything behind your owner's sign-in (mail, calendar, their accounts), or anything you have to click or fill in, is the browser's. A page that fails (blocked, needs a login) says so on its own.`,
      input: v.object({
        urls: v.pipe(v.array(v.pipe(v.string(), v.minLength(4))), v.minLength(1), v.maxLength(MAX_FETCH_URLS)),
      }),
      async run({ data: { urls } }) {
        const asked = [...new Set(urls)];
        // The turn's page reads: as many of these as are left, and a line on the rest.
        const unique = budget ? asked.slice(0, budget.take("pages", asked.length)) : asked;
        if (unique.length === 0) return { output: "No page reads left this turn. Answer with what you have, and say what you could not read." };
        const skipped = asked.length - unique.length;
        try {
          const outcome = await fetchPages(unique);
          record({ provider: "tinyfish", siteKey: "mates.web_fetch", model: "fetch", unit: "urls", quantity: unique.length, costUsd: 0 });
          return { output: `${formatPages(outcome)}${skipped > 0 ? `\n\n(Not read: ${skipped} more, the turn's page reads ran out.)` : leftNote(budget, "pages")}` };
        } catch (error) {
          record({ provider: "tinyfish", siteKey: "mates.web_fetch", model: "fetch", unit: "urls", quantity: unique.length, costUsd: 0, error: errorText(error) });
          throw failedCall(error);
        }
      },
    }),
    defineTool({
      name: "web_task",
      description:
        `Hand a task on a public website to TinyFish's own browser, with your computer off: give the goal (what to click through, enter and bring back, and what not to touch), the URL to start on, and why it needs clicking rather than web_fetch. It works on its own for one to three minutes, and returns what it did, the page it ended on, and the answer, shaped by outputSchema when you give one (a JSON schema: type, properties, items, required; no descriptions). It costs ${credits(AGENT_USD_PER_STEP)} a step, at most ${DEFAULT_MAX_STEPS} steps. ` +
        "Your computer's browser does a task on a site in seconds, with your owner's logins and your owner watching. Use web_task for a long public job your owner does not need to watch (many pages, pagination, a form flow), when the site blocks your computer's browser (a bot check, a \"verify you are human\" page, a block message: try it here once with the same URL and goal), or when your owner asks for it. Never for a site your owner is signed in to; when web_task reports a login wall or stops unsure, use your computer. Never put a password, token or code in the goal. Before a goal that pays, sends a message on your owner's behalf, deletes, or changes account settings, ask your owner and go ahead only on a yes.",
      input: v.object({
        goal: v.pipe(v.string(), v.minLength(10)),
        url: v.pipe(v.string(), v.minLength(4)),
        outputSchema: v.optional(v.record(v.string(), v.unknown())),
        why: v.pipe(v.string(), v.minLength(3)),
      }),
      async run({ data: { goal, url: given, outputSchema, why }, signal }) {
        // TinyFish wants an absolute URL; "books.toscrape.com" is what a model often sends.
        const url = /^https?:\/\//i.test(given) ? given : `https://${given}`;
        const callId = crypto.randomUUID();
        const base = { provider: "tinyfish", siteKey: "mates.web_task", model: "agent", unit: "steps", callId } as const;
        let refusal: string | null;
        try {
          refusal = await gate({ callId, siteKey: base.siteKey, maxCostUsd: DEFAULT_MAX_STEPS * AGENT_USD_PER_STEP });
        } catch (error) {
          refusal = `Could not check your organization's credits (${error instanceof Error ? error.message : String(error)})`;
        }
        if (refusal) {
          return { output: `Not run: ${refusal} Tell your owner, and offer to do it on your computer instead.` };
        }
        // The site alone: an address can carry a sign-in or a reset code.
        console.log(`[tinyfish] task start ${URL.canParse(url) ? new URL(url).hostname : "(not an address)"}: ${clip(why, 120)}`);
        try {
          const outcome = await runTask(goal, url, { outputSchema, signal, pollMs });
          // Settled once TinyFish has counted the steps; the answer goes back now.
          void outcome.billed.then(({ steps, costUsd }) => record({ ...base, quantity: steps, costUsd }));
          return { output: formatTask(outcome) };
        } catch (error) {
          record({ ...base, quantity: 0, costUsd: 0, error: errorText(error) });
          throw failedCall(error);
        }
      },
    }),
  ];
}

const errorText = (error: unknown) =>
  error instanceof TinyFishError
    ? `${error.kind}: ${error.message}`
    : error instanceof ExaError
      ? `exa${error.status ? ` ${error.status}` : ""}: ${error.message}`
      : error instanceof Error
        ? error.message
        : String(error);
