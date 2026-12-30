/**
 * Tolerant JSON parsing for model responses.
 *
 * Claude via OpenRouter does not reliably honor OpenAI-style
 * `response_format: { type: "json_object" }`, so a response may arrive as bare
 * JSON, wrapped in markdown fences, or surrounded by prose. Every JSON-mode
 * call site must go through this rather than calling JSON.parse directly.
 */

/**
 * Parse JSON from a model response that may be fenced or surrounded by prose.
 * Falls back to the outermost {...} span. Throws if nothing parses.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseModelJson<T = any>(raw: string): T {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue to fence/span extraction
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // continue to span extraction
    }
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start !== -1 && end > start) {
    return JSON.parse(trimmed.slice(start, end + 1));
  }
  throw new Error("Model response contained no parseable JSON object");
}
