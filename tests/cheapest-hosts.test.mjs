import { afterEach, describe, expect, test } from "bun:test";
import { aiComplete } from "../apps/web/convex/lib/ai/client.ts";
import { MODEL_CALLER } from "../apps/web/convex/lib/instance.ts";
import { FP8_OR_BETTER, NO_QUANTIZATION_FLOOR, hostPreferences } from "../apps/web/convex/lib/ai/hosts.ts";
import { REGISTRY, getSite } from "../apps/web/convex/lib/ai/registry.ts";
import {
  FP8_OR_BETTER as FLUE_FP8_OR_BETTER,
  NO_QUANTIZATION_FLOOR as FLUE_NO_QUANTIZATION_FLOOR,
  cheapestRequest,
  hostedModel,
} from "../apps/agents/flue/src/hosts.ts";

// Background work nobody watches goes to a model's cheapest host, never one
// below fp8; work people wait on keeps
// OpenRouter's default routing.

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A ctx whose ledger writes and lookups do nothing. */
const ctx = { runQuery: async () => null, runMutation: async () => null };

const ok = () =>
  new Response(JSON.stringify({ id: "gen-1", choices: [{ message: { content: "hi" } }], usage: { cost: 0.0001 } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

/** Stubs OpenRouter, answering with `answers` in turn, and keeps each request body. */
function stubOpenRouter(answers) {
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return (answers.shift() ?? ok)();
  };
  return bodies;
}

process.env.OPENROUTER_API_KEY ??= "test-key";

describe("registry sites", () => {
  test("background sites declare cheapest hosts; work people wait on does not", () => {
    for (const key of [
      "channels.feed_screen",
    ]) {
      expect(getSite(key)?.hosts).toBe("cheapest");
    }
    for (const key of [
      "apps.builder",
      "apps.ai",
      "generation.home_greeting",
      "generation.mate_router",
      "channels.output_check",
    ]) {
      expect(getSite(key)?.hosts).toBeUndefined();
    }
  });

  test("the only host choice there is is cheapest", () => {
    const choices = new Set(REGISTRY.flatMap((g) => g.sites.map((s) => s.hosts)));
    expect([...choices].filter(Boolean)).toEqual(["cheapest"]);
  });
});

describe("hostPreferences", () => {
  test("cheapest sorts by price and never goes below fp8; first-party hosts stay in", () => {
    expect(hostPreferences("cheapest", "z-ai/glm-5.3-flash")).toEqual({ sort: "price", quantizations: [...FP8_OR_BETTER] });
    for (const q of ["fp8", "bf16", "fp16", "unknown"]) expect(FP8_OR_BETTER).toContain(q);
    for (const q of ["fp4", "nvfp4", "mxfp4", "int4", "fp6", "int8"]) expect(FP8_OR_BETTER).not.toContain(q);
    expect(hostPreferences(undefined, "z-ai/glm-5.3-flash")).toBeUndefined();
  });

  test("the Flue agents send the same list", () => {
    expect([...FLUE_FP8_OR_BETTER]).toEqual([...FP8_OR_BETTER]);
  });
});

describe("aiComplete", () => {
  test("names the app to OpenRouter only where the edition has a name to give", async () => {
    stubOpenRouter([]);
    const answer = globalThis.fetch;
    let headers;
    globalThis.fetch = (url, init) => { headers = init.headers; return answer(url, init); };
    await aiComplete(ctx, { siteKey: "generation.home_greeting", title: "A title", messages: [{ role: "user", content: "x" }] });
    expect(headers["HTTP-Referer"]).toBe(MODEL_CALLER?.url);
    expect(headers["X-Title"]).toBe(MODEL_CALLER ? "A title" : undefined);
  });

  test("a background site's request carries the provider preferences", async () => {
    const bodies = stubOpenRouter([]);
    await aiComplete(ctx, {
      siteKey: "channels.feed_screen",
      modelOverride: "z-ai/glm-5.3-flash",
      messages: [{ role: "user", content: "x" }],
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].provider).toEqual({ sort: "price", quantizations: [...FP8_OR_BETTER] });
  });

  test("a site people wait on carries none", async () => {
    const bodies = stubOpenRouter([]);
    await aiComplete(ctx, { siteKey: "generation.home_greeting", messages: [{ role: "user", content: "x" }] });
    expect(bodies[0].provider).toBeUndefined();
  });

  test("a model with no host at fp8 or better runs on default routing rather than failing", async () => {
    const bodies = stubOpenRouter([() => new Response("No endpoints found", { status: 404 })]);
    const result = await aiComplete(ctx, {
      siteKey: "channels.feed_screen",
      modelOverride: "z-ai/glm-5.3-flash",
      messages: [{ role: "user", content: "x" }],
    });
    expect(result.content).toBe("hi");
    expect(bodies).toHaveLength(2);
    expect(bodies[0].provider).toBeDefined();
    expect(bodies[1].provider).toBeUndefined();
  });

  test("other refusals are not sent again", async () => {
    const bodies = stubOpenRouter([() => new Response("bad", { status: 400 })]);
    await expect(
      aiComplete(ctx, {
        siteKey: "channels.feed_screen",
        modelOverride: "z-ai/glm-5.3-flash",
        messages: [{ role: "user", content: "x" }],
      }),
    ).rejects.toThrow(/400/);
    expect(bodies).toHaveLength(1);
  });
});

describe("Flue agents", () => {
  test("a cheapest variant names the model and carries the preference", () => {
    expect(hostedModel("openrouter/z-ai/glm-5.3-flash", "cheapest")).toBe("openrouter/z-ai/glm-5.3-flash:cheapest");
    expect(hostedModel("openrouter/z-ai/glm-5.3-flash:cheapest", "cheapest")).toBe(
      "openrouter/z-ai/glm-5.3-flash:cheapest",
    );
    expect(hostedModel("openrouter/z-ai/glm-5.3-flash", undefined)).toBe("openrouter/z-ai/glm-5.3-flash");
  });

  test("the outgoing request names the real model and asks for the cheapest host", () => {
    const body = { model: "z-ai/glm-5.3-flash:cheapest", messages: [] };
    expect(cheapestRequest(body)).toBe(true);
    expect(body).toEqual({
      model: "z-ai/glm-5.3-flash",
      messages: [],
      provider: { sort: "price", quantizations: [...FP8_OR_BETTER] },
    });
    const plain = { model: "moonshotai/kimi-k3", messages: [] };
    expect(cheapestRequest(plain)).toBe(false);
    expect(plain).toEqual({ model: "moonshotai/kimi-k3", messages: [] });
  });
});

describe("the models with no quantization floor", () => {
  test("Kimi K3 alone goes to its cheapest host with no floor, in the backend and in Flue", () => {
    expect([...NO_QUANTIZATION_FLOOR]).toEqual(["moonshotai/kimi-k3"]);
    expect([...FLUE_NO_QUANTIZATION_FLOOR]).toEqual([...NO_QUANTIZATION_FLOOR]);
    expect(hostPreferences("cheapest", "moonshotai/kimi-k3")).toEqual({ sort: "price" });
    expect(hostPreferences(undefined, "moonshotai/kimi-k3")).toBeUndefined();
    // Every other model keeps the floor, Kimi K3.1 Pro included.
    expect(hostPreferences("cheapest", "moonshotai/kimi-k3.1-pro")).toEqual({ sort: "price", quantizations: [...FP8_OR_BETTER] });
    const kimi = { model: "moonshotai/kimi-k3:cheapest", messages: [] };
    expect(cheapestRequest(kimi)).toBe(true);
    expect(kimi).toEqual({ model: "moonshotai/kimi-k3", messages: [], provider: { sort: "price" } });
    const pro = { model: "moonshotai/kimi-k3.1-pro:cheapest", messages: [] };
    cheapestRequest(pro);
    expect(pro.provider).toEqual({ sort: "price", quantizations: [...FP8_OR_BETTER] });
  });
});
