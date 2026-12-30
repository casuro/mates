/* What a tool's parameter schema may say to every model provider.

   A plugin's tools arrive with whatever JSON Schema its server wrote, and a
   model is served by many providers (OpenRouter picks one per request).
   Some build a grammar from the schema to constrain the model's output,
   with a regular expression engine that has no lookaround. Canva's
   import-design-from-url forbids a few hosts in its `url` with negative
   lookaheads, and one provider of z-ai/glm-5.3-flash (OpenInference)
   answers any request carrying that pattern with HTTP 400 "Request could
   not be processed": the whole turn fails over one tool the turn never
   meant to call.

   So a `pattern` that uses lookaround is left out of what the model is
   sent. Nothing is given up: the pattern only ever hinted to the model, and
   the plugin's own server still checks the argument when the tool is
   called. Pure, so tests/tool-schemas.test.mjs can check it. */

type Schema = Record<string, unknown>;

/** Lookahead and lookbehind, positive and negative: (?= (?! (?<= (?<! */
const LOOKAROUND = /\(\?<?[=!]/;

/** Keywords whose value is a map of names to schemas. A name in one (a property called "pattern") is not a keyword. */
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);

/** Keywords whose value is one schema, or a list of them. */
const SCHEMAS = new Set([
  "items",
  "prefixItems",
  "additionalItems",
  "additionalProperties",
  "unevaluatedItems",
  "unevaluatedProperties",
  "propertyNames",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "allOf",
  "anyOf",
  "oneOf",
]);

const isSchema = (value: unknown): value is Schema => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The schema with every lookaround `pattern` left out, at any depth, and
 * each place one was dropped added to `dropped` as a path ("url",
 * "items.url"). The very same object comes back when nothing was dropped,
 * so an untouched schema costs nothing and keeps its identity.
 */
export function portableSchema<S>(schema: S, dropped: string[] = [], path = ""): S {
  if (!isSchema(schema)) return schema;
  let next: Schema | undefined;
  const set = (key: string, value: unknown) => {
    next ??= { ...schema };
    next[key] = value;
  };
  for (const [key, value] of Object.entries(schema)) {
    if (key === "pattern") {
      if (typeof value === "string" && LOOKAROUND.test(value)) {
        next ??= { ...schema };
        delete next.pattern;
        dropped.push(path || "(root)");
      }
    } else if (SCHEMA_MAPS.has(key) && isSchema(value)) {
      let map: Schema | undefined;
      for (const [name, child] of Object.entries(value)) {
        const cleaned = portableSchema(child, dropped, path ? `${path}.${name}` : name);
        if (cleaned !== child) (map ??= { ...value })[name] = cleaned;
      }
      if (map) set(key, map);
    } else if (SCHEMAS.has(key)) {
      if (Array.isArray(value)) {
        const cleaned = value.map((child) => portableSchema(child, dropped, path));
        if (cleaned.some((child, i) => child !== value[i])) set(key, cleaned);
      } else {
        const cleaned = portableSchema(value, dropped, key === "items" ? `${path}[]` : path);
        if (cleaned !== value) set(key, cleaned);
      }
    }
  }
  return (next ?? schema) as S;
}
