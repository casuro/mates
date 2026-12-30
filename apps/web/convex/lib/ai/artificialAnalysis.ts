// The one client for artificialanalysis.ai's language model list, used by
// the model registry sync (convex/ai/models.ts) and the weekly benchmarks
// (convex/ai/benchmarks.ts).
//
// The legacy /api/v2/data/llms/models endpoint was retired on 2026-11-04
// and answers 410. Its replacement is paged and comes in two tiers: the
// Pro list, and a free list a Pro key may also read. Which one a key
// covers is not something we store, so a 403 on the Pro list falls back
// to the free one. Docs: https://artificialanalysis.ai/data-api/docs

const BASE = "https://artificialanalysis.ai/api/v2/language/models";
/** A runaway guard: the list is a couple of pages of 200. */
const MAX_PAGES = 20;

type Num = number | null | undefined;

interface RawModel {
  slug: string;
  model_creator?: { id?: string; slug?: string; name?: string };
  evaluations?: Record<string, Num>;
  pricing?: {
    price_1m_input_tokens?: Num;
    price_1m_output_tokens?: Num;
    price_1m_blended_3_to_1?: Num;
  };
  performance?: { median_output_tokens_per_second?: Num; median_time_to_first_token_seconds?: Num };
  performance_v3?: { mean_output_tokens_per_second?: Num; mean_time_to_first_token_seconds?: Num };
}

interface Page {
  data?: RawModel[];
  pagination?: { has_more?: boolean };
}

/** One model as both callers read it, whatever tier answered. */
export interface AaModel {
  slug: string;
  /** The creator as a slug ("openai", "zhipu-ai"), for matching to OpenRouter. */
  creator: string;
  intelligence?: number;
  codingIndex?: number;
  mathIndex?: number;
  price1mInput?: number;
  price1mOutput?: number;
  price1mBlended?: number;
  outputTokensPerSecond?: number;
  timeToFirstTokenSeconds?: number;
}

export type AaResult = { ok: true; models: AaModel[] } | { ok: false; reason: string };

const num = (x: Num): number | undefined => (typeof x === "number" ? x : undefined);
const slugify = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function normalize(m: RawModel): AaModel {
  const e = m.evaluations ?? {};
  // performance_v3 (means) replaces performance (medians), whose fields
  // all read null from 2026-12-10.
  const v3 = m.performance_v3 ?? {};
  const v2 = m.performance ?? {};
  return {
    slug: m.slug,
    creator: m.model_creator?.slug ?? slugify(m.model_creator?.name ?? ""),
    intelligence: num(e.artificial_analysis_intelligence_index),
    codingIndex: num(e.artificial_analysis_coding_index),
    mathIndex: num(e.artificial_analysis_math_index),
    price1mInput: num(m.pricing?.price_1m_input_tokens),
    price1mOutput: num(m.pricing?.price_1m_output_tokens),
    price1mBlended: num(m.pricing?.price_1m_blended_3_to_1),
    outputTokensPerSecond:
      num(v3.mean_output_tokens_per_second) ?? num(v2.median_output_tokens_per_second),
    timeToFirstTokenSeconds:
      num(v3.mean_time_to_first_token_seconds) ?? num(v2.median_time_to_first_token_seconds),
  };
}

async function readAll(url: string, key: string): Promise<{ status: number; models?: AaModel[] }> {
  const models: AaModel[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const res = await fetch(`${url}?page=${page}`, { headers: { "x-api-key": key } });
    if (!res.ok) return { status: res.status };
    const body = (await res.json()) as Page;
    for (const m of body.data ?? []) if (m?.slug) models.push(normalize(m));
    if (!body.pagination?.has_more) break;
  }
  return { status: 200, models };
}

/** Every language model Artificial Analysis lists, or why there are none. */
export async function fetchAaModels(key: string | undefined): Promise<AaResult> {
  if (!key) return { ok: false, reason: "ARTIFICIAL_ANALYSIS_API_KEY is not set" };
  try {
    let read = await readAll(BASE, key);
    if (read.status === 403) read = await readAll(`${BASE}/free`, key);
    if (!read.models) return { ok: false, reason: `Artificial Analysis returned ${read.status}` };
    if (read.models.length === 0) return { ok: false, reason: "Artificial Analysis returned no models" };
    return { ok: true, models: read.models };
  } catch (error) {
    return {
      ok: false,
      reason: `Artificial Analysis failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
