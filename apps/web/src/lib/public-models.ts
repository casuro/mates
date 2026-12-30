import type { PublicModelRow } from "../../convex/ai/publicModels";
import { shortModelName } from "./mate-chat/model-facts";
import { MONO_PROVIDERS, providerLogoPath, providerName } from "./mate-chat/providers";

// The public list of models (GET /api/models): the one place a model row becomes what a screen draws.

export interface PublicModel {
  id: string;
  name: string;
  maker: { id: string; name: string };
  /** `mono`: one black shape on nothing, for the screen to paint in its own ink; it vanishes on a dark ground otherwise. */
  logo: { url: string; mono: boolean };
  description?: string;
  tier?: string;
  /** The day OpenRouter listed it, YYYY-MM-DD. */
  released?: string;
  /** Tokens. */
  context?: number;
  maxOutput?: number;
  input: string[];
  output: string[];
  tools: boolean;
  /** Left out for Casuro Auto, as its price is: both are its choice's. */
  thinking?: boolean;
  /** USD per million tokens. */
  price?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  speed?: { tokensPerSecond?: number; secondsToFirstToken?: number };
  scores?: { intelligence?: number; coding?: number; math?: number };
}

const DESCRIPTION_MAX = 200;

/** The first sentence, without markdown links, cut at a word where it runs long. */
function shortDescription(text: string | undefined): string | undefined {
  const plain = text?.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  if (!plain) return undefined;
  const first = plain.split(/(?<=[.!?]) (?=[A-Z])/)[0];
  if (first.length <= DESCRIPTION_MAX) return first;
  return `${first.slice(0, DESCRIPTION_MAX).replace(/\s+\S*$/, "")}...`;
}

/** Prices are stored multiplied up from a price per token, which leaves dust; a negative one means "varies". */
const price = (usd: number | undefined) =>
  usd === undefined || usd < 0 ? undefined : Number(usd.toFixed(6));

/** The group, or nothing when none of it is known. */
const known = <T extends object>(group: T): T | undefined =>
  Object.values(group).some((value) => value !== undefined) ? group : undefined;

/** A maker with no mark of its own shows its first letter, as ProviderLogo does, drawn here so it needs no other site. */
function letterMark(maker: string): string {
  const letter = maker.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 1).toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="12" fill="#10121a"/><text x="24" y="24" dy=".35em" text-anchor="middle" font-family="system-ui,sans-serif" font-size="24" font-weight="600" fill="#fff">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** `site`: this app's public address, with no slash at the end. */
export function publicModel(row: PublicModelRow, site: string): PublicModel {
  const maker = providerName(row.provider);
  const mark = providerLogoPath(row.provider);
  return {
    id: row.modelId,
    name: shortModelName(row.name),
    maker: { id: row.provider, name: maker },
    logo: { url: mark ? `${site}${mark}` : letterMark(maker), mono: MONO_PROVIDERS.has(row.provider) },
    description: shortDescription(row.description),
    tier: row.tier,
    released: row.releasedAt === undefined ? undefined : new Date(row.releasedAt).toISOString().slice(0, 10),
    context: row.contextLength,
    maxOutput: row.maxCompletionTokens,
    input: row.inputModalities,
    output: row.outputModalities,
    tools: row.supportsTools,
    thinking: row.supportsReasoning,
    price: known({
      input: price(row.price1mInput),
      output: price(row.price1mOutput),
      cacheRead: price(row.price1mCacheRead),
      cacheWrite: price(row.price1mCacheWrite),
    }),
    speed: known({ tokensPerSecond: row.outputTokensPerSecond, secondsToFirstToken: row.timeToFirstTokenSeconds }),
    scores: known({ intelligence: row.intelligence, coding: row.codingIndex, math: row.mathIndex }),
  };
}
