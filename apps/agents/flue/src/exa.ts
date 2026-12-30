// Exa's Search API (https://docs.exa.ai/reference/search): a mate's
// web_search when EXA_API_KEY is set. What sets it
// apart from a ranked list of links is that each result carries the
// passages of the page that bear on the query, so the model judges what is
// out there from the pages' own words and reads far fewer of them in full.
// The key lives on this host only and never enters a sandbox.
//
// Exa states what each request cost in its answer (`costDollars.total`),
// which is what the ledger records; a search is metered from the first one.

const SEARCH_URL = "https://api.exa.ai/search";
const TIMEOUT_MS = 30_000;
/** Results asked for per search: enough to choose from, few enough to read. */
const RESULTS = 8;
/** Characters of passages asked for per result. */
const HIGHLIGHT_CHARS = 700;

/** Whether web_search goes to Exa: the rollout switch. */
export function exaEnabled(): boolean {
  return Boolean(process.env.EXA_API_KEY);
}

/** What a search can be narrowed to, as Exa names them. */
export const SEARCH_CATEGORIES = ["company", "people", "news", "research paper", "personal site", "financial report"] as const;
export type SearchCategory = (typeof SEARCH_CATEGORIES)[number];

export interface ExaSearchOptions {
  category?: SearchCategory;
  includeDomains?: string[];
  excludeDomains?: string[];
}

export interface ExaResult {
  title: string;
  url: string;
  /** The passages of the page that bear on the query, joined. */
  snippet: string;
  /** The day the page was published, YYYY-MM-DD, when Exa knows it. */
  date?: string;
}

export interface ExaSearch {
  results: ExaResult[];
  /** What Exa says the request cost, when its answer says. */
  costUsd?: number;
}

/** A search that did not answer, in words the model can pass on. */
export class ExaError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ExaError";
  }
}

interface SearchBody {
  results?: { title?: string | null; url?: string; publishedDate?: string | null; highlights?: string[]; text?: string }[];
  costDollars?: { total?: number };
}

/** One search: the results, each with the passages that bear on the query. */
export async function exaSearch(query: string, options: ExaSearchOptions = {}, signal?: AbortSignal): Promise<ExaSearch> {
  const key = process.env.EXA_API_KEY;
  if (!key) throw new ExaError("Web search is not set up (no Exa key)");
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(SEARCH_URL, {
      method: "POST",
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({
        query,
        type: "auto",
        numResults: RESULTS,
        ...(options.category ? { category: options.category } : {}),
        ...(options.includeDomains?.length ? { includeDomains: options.includeDomains } : {}),
        ...(options.excludeDomains?.length ? { excludeDomains: options.excludeDomains } : {}),
        contents: { highlights: { query, maxCharacters: HIGHLIGHT_CHARS } },
      }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new ExaError(`Web search did not answer (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
    console.log(`[exa] search ${res.status} in ${Date.now() - started} ms`);
    throw new ExaError(
      res.status === 401 || res.status === 403
        ? "Web search refused the key"
        : res.status === 402
          ? "Web search is out of credit"
          : res.status === 429
            ? "Web search is rate limited; try again in a moment"
            : `Web search failed (${res.status}${detail ? `: ${detail}` : ""})`,
      res.status,
    );
  }
  const body = (await res.json()) as SearchBody;
  const seen = new Set<string>();
  const results = (body.results ?? []).flatMap((r) => {
    if (!r.url || seen.has(r.url)) return [];
    seen.add(r.url);
    return [{
      title: (r.title || r.url).trim(),
      url: r.url,
      snippet: (r.highlights?.join(" ... ") || r.text || "").replace(/\s+/g, " ").trim(),
      ...(r.publishedDate ? { date: r.publishedDate.slice(0, 10) } : {}),
    }];
  });
  console.log(`[exa] search ${results.length} results in ${Date.now() - started} ms`);
  const cost = body.costDollars?.total;
  return { results, ...(typeof cost === "number" ? { costUsd: cost } : {}) };
}

/** Sites that show a page only after signing in: a result can still say something, but the page cannot be read. */
const WALLED = /(^|\.)(linkedin\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|crunchbase\.com|pitchbook\.com|glassdoor\.com)$/i;
export const isWalled = (url: string) => {
  try {
    return WALLED.test(new URL(url).hostname);
  } catch {
    return false;
  }
};
