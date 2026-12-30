import { expect, test } from "bun:test";
import { sendWithRetry } from "../apps/agents/flue/src/openrouter-cost.ts";

// A model request that dies before any response ("Connection error." in the
// OpenAI SDK) failed the whole builder turn, since Flue does not retry it.
// apps/agents/flue/src/openrouter-cost.ts retries those, and only those.

const noWait = async () => {};
const refused = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) });

test("a request that got no response is sent again", async () => {
  let calls = 0;
  const send = async () => {
    calls++;
    if (calls < 3) throw refused();
    return new Response("ok", { status: 200 });
  };
  const res = await sendWithRetry("https://x", {}, send, noWait);
  expect(await res.text()).toBe("ok");
  expect(calls).toBe(3);
});

test("an HTTP error is an answer, not retried here", async () => {
  let calls = 0;
  const res = await sendWithRetry("https://x", {}, async () => (calls++, new Response("no", { status: 502 })), noWait);
  expect(res.status).toBe(502);
  expect(calls).toBe(1);
});

test("it gives up after its retries, and never retries a cancelled request", async () => {
  let calls = 0;
  const send = async () => {
    calls++;
    throw refused();
  };
  await expect(sendWithRetry("https://x", {}, send, noWait)).rejects.toThrow("fetch failed");
  expect(calls).toBe(4);

  calls = 0;
  const controller = new AbortController();
  controller.abort();
  await expect(sendWithRetry("https://x", { signal: controller.signal }, send, noWait)).rejects.toThrow();
  expect(calls).toBe(1);
});
