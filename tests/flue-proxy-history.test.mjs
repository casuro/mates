import { afterEach, expect, test } from "bun:test";
import { NextRequest } from "../apps/web/node_modules/next/server.js";
import { HISTORY_BYTE_BUDGET, proxyFlueConversation } from "../apps/web/src/lib/flue/proxy.ts";

// A builder chat whose last 50 turns passed a host's 6 MB response limit
// got a 413 for its history and sat empty, with every reply on the server.

const fetched = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetched;
});

const TURN = "x".repeat(200_000);

/** A Flue history page of `limit` turns of 200 KB each, newest last. */
function fakeFlue(asked) {
  return async (url) => {
    const limit = Number(new URL(url).searchParams.get("limit"));
    asked.push(limit);
    const messages = Array.from({ length: limit }, (_, i) => ({ id: `m${50 - limit + i}`, text: TURN }));
    return Response.json({ messages, before: limit < 50 ? `m${50 - limit}` : null });
  };
}

function historyRequest(limit) {
  return proxyFlueConversation(new NextRequest(`https://app.acme.example/api/flue/builder/s1?view=history&limit=${limit}`), {
    upstream: { url: "https://flue.example", token: "t" },
    agentPath: "/agents/assessment-builder",
    conversationId: "s1",
    publicConversationPath: "/api/flue/builder/s1",
    subpath: [],
  });
}

test("a history page over the budget is asked for again with fewer messages, newest kept", async () => {
  const asked = [];
  globalThis.fetch = fakeFlue(asked);
  const res = await historyRequest(50);
  const body = await res.text();
  expect(res.status).toBe(200);
  expect(asked).toEqual([50, 25, 12]);
  expect(body.length).toBeLessThanOrEqual(HISTORY_BYTE_BUDGET);
  const page = JSON.parse(body);
  expect(page.messages.map((m) => m.id).at(-1)).toBe("m49");
  // The rest are older pages, from where this one starts.
  expect(page.before).toBe("m38");
});

test("a history page within the budget is passed through as Flue sent it", async () => {
  const asked = [];
  globalThis.fetch = fakeFlue(asked);
  const res = await historyRequest(10);
  expect(asked).toEqual([10]);
  expect(JSON.parse(await res.text()).messages).toHaveLength(10);
});
