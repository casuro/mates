import { expect, test } from "bun:test";
import { preparedTurns, prepareOnSend, sentMessage } from "../apps/agents/flue/src/prepared-turns.ts";

// Hono is apps/agents/flue's dependency, not the root's.
const { Hono } = await import("../apps/agents/flue/node_modules/hono/dist/index.js");

// Flue fixes a submission's model from the render that starts it, before
// useAgentStart runs, so a mate's new model (or Casuro Auto's choice) used
// to reach the next message rather than this one. A send is now prepared
// before the runtime admits it (apps/agents/flue/src/prepared-turns.ts).

function app(prepare) {
  const seen = [];
  const hono = new Hono();
  hono.post("/agents/mate/:id", prepareOnSend(prepare));
  // Stands in for the agent router: it must still read the body as sent.
  hono.post("/agents/mate/:id", async (c) => {
    seen.push(await c.req.json());
    return c.json({ ok: true });
  });
  hono.post("/agents/mate/:id/abort", (c) => c.json({ aborted: true }));
  return { hono, seen };
}

const send = (hono, path, body) =>
  hono.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("a send is prepared before the agent admits it, and reaches it unchanged", async () => {
  const order = [];
  const { hono, seen } = app(async (id, message) => {
    order.push(["prepare", id, message]);
  });
  const body = { kind: "user", body: "Reply with one word: ready.", initialData: { mateId: "m1" } };
  const res = await send(hono, "/agents/mate/m1", body);
  expect(res.status).toBe(200);
  expect(order).toEqual([["prepare", "m1", { kind: "user", body: "Reply with one word: ready." }]]);
  expect(seen).toEqual([body]);
});

test("a prepare that fails costs the turn its fresh values, never the message", async () => {
  const { hono, seen } = app(async () => {
    throw new Error("Convex is down");
  });
  const res = await send(hono, "/agents/mate/m1", { body: "hi" });
  expect(res.status).toBe(200);
  expect(seen).toEqual([{ body: "hi" }]);
});

test("only a send to the conversation is prepared", async () => {
  let calls = 0;
  const { hono } = app(async () => void calls++);
  await send(hono, "/agents/mate/m1/abort", {});
  expect(calls).toBe(0);
});

test("the message is read from Flue's flat send envelope", () => {
  expect(sentMessage({ body: "hi" })).toEqual({ kind: "user", body: "hi" });
  const image = { type: "image", mimeType: "image/png", data: "AA==" };
  expect(sentMessage({ kind: "user", body: "look", attachments: [image] })).toEqual({ kind: "user", body: "look", attachments: [image] });
  expect(sentMessage({ kind: "signal", type: "routine.due", body: "{}" })).toEqual({ kind: "signal", type: "routine.due", body: "{}" });
  // A call report's outcome decides its model, so a signal keeps its attributes (strings only).
  expect(sentMessage({ kind: "signal", type: "phone.call", body: "{}", attributes: { outcome: "message", n: 1 } })).toEqual({
    kind: "signal",
    type: "phone.call",
    body: "{}",
    attributes: { outcome: "message" },
  });
  expect(sentMessage({ kind: "user" })).toBeNull();
  expect(sentMessage(null)).toBeNull();
});

test("a prepared value is forgotten once settled, unless a newer send replaced it", () => {
  const turns = preparedTurns();
  const first = { model: "x-ai/grok-4.6" };
  const second = { model: "anthropic/claude-haiku-5.5" };
  turns.set("m1", first);
  turns.set("m1", second);
  turns.settle("m1", first);
  expect(turns.get("m1")).toBe(second);
  turns.settle("m1", second);
  expect(turns.get("m1")).toBeUndefined();
});
