import { expect, jest, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";

// The timeline of steps a Slack turn streams above the reply
// (apps/agents/flue/src/channels/slack.ts). The rule: no step is ever left
// in_progress when the stream is stopped, since Slack paints such a step
// red; and a tool error the model recovered from is not an error for the
// reader, so its step is complete, with the reason as its details.
//
// The turn is driven through the channel's own `observe` handler with a
// recorded event sequence. Slack is a small model of the stream: each call
// lands after its own delay, as two requests in flight through Convex can,
// and a stop marks whatever is still in progress as an error. The clock is
// a stand-in too: the delays pass in order, and without being waited out.

const runtime = await import("../apps/agents/flue/node_modules/@flue/runtime/dist/index.mjs");
const glue = await import("../apps/agents/flue/src/glue.ts");

/** Lets `ms` go by, 10 at a time, with everything the timers set off done before the next ones. */
const realTimeout = globalThis.setTimeout;
async function pass(ms) {
  for (let gone = 0; gone < ms; gone += 10) {
    jest.advanceTimersByTime(10);
    await new Promise((r) => realTimeout(r, 0));
  }
}

/** Slack's side: the steps of the growing message, in the order calls land. */
function slackModel(delays) {
  const steps = new Map();
  const landed = [];
  let stopped = false;
  let n = 0;
  return {
    steps, landed,
    async call(args) {
      const delay = delays[n++] ?? 10;
      await new Promise((r) => setTimeout(r, delay));
      if (stopped) throw new Error("message_not_in_streaming_state");
      landed.push({ op: args.op, chunks: args.chunks ?? [] });
      for (const c of args.chunks ?? []) {
        if (c.type === "task_update") steps.set(c.id, { ...steps.get(c.id), ...c });
      }
      if (args.op === "stop") {
        stopped = true;
        for (const s of steps.values()) if (s.status === "in_progress") s.status = "error";
      }
      return { ts: "9.0" };
    },
  };
}

async function runTurn(events, delays) {
  const saved = process.env.SLACK_SIGNING_SECRET;
  process.env.SLACK_SIGNING_SECRET = "signing";
  let handler;
  const observe = spyOn(runtime, "observe").mockImplementation((fn) => { handler = fn; return () => undefined; });
  const slack = slackModel(delays);
  const convexClient = spyOn(glue, "convexClient").mockReturnValue({
    mutation: async () => ({ mateId: "mates:jack", mateName: "Jack" }),
    action: async (_ref, args) => (args.op ? slack.call(args) : undefined),
  });
  const glueSecret = spyOn(glue, "glueSecret").mockReturnValue("glue");
  const dispatch = spyOn(runtime, "dispatch").mockImplementation(async () => ({}));
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    // A fresh instance, so its observe() lands in the spy above.
    const { channel } = await import(`../apps/agents/flue/src/channels/slack.ts?steps=${Math.random()}`);
    const body = JSON.stringify({ type: "event_callback", team_id: "T1", event_id: `Ev${Math.random()}`, event: { type: "message", channel_type: "im", channel: "D1", user: "U1", text: "news?", ts: "1.0" } });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = `v0=${createHmac("sha256", "signing").update(`v0:${timestamp}:${body}`).digest("hex")}`;
    await channel.request("/webhook", { method: "POST", body, headers: { "x-slack-request-timestamp": timestamp, "x-slack-signature": signature } });
    jest.useFakeTimers();
    for (const event of events) {
      if (typeof event === "number") await pass(event);
      else handler({ instanceId: "mates:jack", ...event });
    }
    // Until the stream is stopped, however the calls land.
    for (let waited = 0; !slack.landed.some((c) => c.op === "stop") && waited < 4000; waited += 50) await pass(50);
    await pass(1000);
    return slack;
  } finally {
    jest.useRealTimers();
    observe.mockRestore(); convexClient.mockRestore(); glueSecret.mockRestore(); dispatch.mockRestore(); log.mockRestore();
    if (saved === undefined) delete process.env.SLACK_SIGNING_SECRET;
    else process.env.SLACK_SIGNING_SECRET = saved;
  }
}

const stale = "No element r12 on the page now; take a fresh look first";
const reply = { role: "assistant", content: [{ type: "text", text: "Here is today's top story." }] };

test("a recovered tool error is complete with its reason, and the last thinking is complete before stop", async () => {
  const slack = await runTurn([
    { type: "tool_start", toolName: "browser_click", toolCallId: "c1" },
    { type: "tool", toolName: "browser_click", toolCallId: "c1", isError: true, result: { content: [{ type: "text", text: stale }], details: {} } },
    700,
    { type: "thinking_start" },
    { type: "thinking_delta", delta: "Take a fresh look, then answer." },
    700,
    { type: "text_delta", text: "Here is today's top story." },
    { type: "message_end", message: reply },
    { type: "submission_settled", submissionId: "s1", outcome: "completed" },
  ],
  // start; the append holding the thinking step is slow; the last append is
  // fast; the stop is slow. Sent all at once, they would land out of order.
  [50, 800, 20, 900]);

  expect(slack.landed.map((c) => c.op)).toEqual(["start", "append", "append", "stop"]);
  const updates = slack.landed.flatMap((c) => c.chunks.filter((k) => k.type === "task_update").map((k) => `${k.id} ${k.status ?? "-"}`));
  // The thinking step's completion lands after its start, and before stop.
  expect(updates).toEqual(["c1 complete", "thinking-1 in_progress", "thinking-1 complete"]);
  expect(slack.steps.get("c1")).toEqual({ type: "task_update", id: "c1", title: "Using the browser", status: "complete", details: stale });
  expect(slack.steps.get("thinking-1").status).toBe("complete");
  expect([...slack.steps.values()].filter((s) => s.status !== "complete")).toEqual([]);
});

test("a turn that fails still reads as an error: its open step is red", async () => {
  const slack = await runTurn([
    { type: "tool_start", toolName: "browser_open", toolCallId: "c1" },
    700,
    { type: "submission_settled", submissionId: "s1", outcome: "failed", error: { message: "Flue model turn failed" } },
  ], [50, 20, 20]);

  expect(slack.landed.at(-1).op).toBe("stop");
  expect(slack.landed.at(-2).chunks).toContainEqual({ type: "task_update", id: "c1", title: "Using the browser", status: "error", details: "Flue model turn failed" });
  expect(slack.steps.get("c1").status).toBe("error");
});
