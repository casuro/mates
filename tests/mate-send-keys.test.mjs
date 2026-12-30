import { afterEach, expect, test } from "bun:test";
import { NextRequest } from "../apps/web/node_modules/next/server.js";
import { FlueApiError } from "../apps/web/node_modules/@flue/sdk/dist/index.mjs";
import { alreadyTaken, sendKeys } from "../apps/web/src/lib/mate-chat/send-keys.ts";

// One key for a message's life, so that one sent again is answered once.

const user = (id, text) => ({ id, role: "user", submissionId: `sub-${id}`, parts: [{ type: "text", text }] });
const keys = () => {
  let made = 0;
  const sender = sendKeys(() => `k${++made}`);
  const used = [];
  const send = (text, { fails = false, messages = [], images = [] } = {}) =>
    sender
      .send(text, images, messages, async (key) => {
        used.push(key);
        if (fails) throw new Error("offline");
      })
      .catch(() => {});
  return { send, used };
};

test("each message has a key of its own, and a retry the one it had", async () => {
  const { send, used } = keys();
  await send("hi");
  await send("hi");
  await send("book it", { fails: true });
  await send("book it", { fails: true });
  await send("book it");
  await send("book it");
  expect(used).toEqual(["k1", "k2", "k3", "k3", "k3", "k4"]);
});

test("the same words with another picture, or after another message, are a new message", async () => {
  const { send, used } = keys();
  await send("look", { fails: true, images: [{ data: "a" }] });
  await send("look", { fails: true, images: [{ data: "b" }] });
  await send("never mind");
  await send("look", { images: [{ data: "b" }] });
  expect(used).toEqual(["k1", "k2", "k3", "k4"]);
});

test("words seen to have arrived are a new message when said again", async () => {
  const { send, used } = keys();
  const before = [user("1", "yes")];
  await send("yes", { fails: true, messages: before });
  await send("yes", { fails: true, messages: before });
  await send("yes", { messages: [...before, user("2", "yes")] });
  expect(used).toEqual(["k1", "k1", "k2"]);
});

test("only the conflict of a repeated key means the message was taken", () => {
  const conflict = (type, meta) => new FlueApiError(409, { error: { type, message: "", meta } });
  expect(alreadyTaken(conflict("submission_conflict", { submissionId: "sub_1" }))).toBe("sub_1");
  expect(alreadyTaken(conflict("agent_instance_exists", { uid: "u" }))).toBeNull();
  expect(alreadyTaken(new FlueApiError(402, { error: "Out of credits" }))).toBeNull();
  expect(alreadyTaken(new TypeError("Failed to fetch"))).toBeNull();
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the key, and the Mac it was sent from, reach Flue through the proxy, and Flue's conflict comes back", async () => {
  // By its own path: other tests stand a mock in for "@/lib/flue/proxy".
  const { proxyFlueConversation } = await import("../apps/web/src/lib/flue/proxy.ts?send-keys");
  let sent;
  const conflict = { error: { type: "submission_conflict", message: "", meta: { submissionId: "sub_1" } } };
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body);
    return Response.json(conflict, { status: 409 });
  };
  const res = await proxyFlueConversation(
    new NextRequest("https://mates.example/api/flue/mates/m1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "user", body: "hi", idempotencyKey: "k1", mac: { id: "mac1" } }),
    }),
    {
      upstream: { url: "https://flue.example", token: "t" },
      agentPath: "/agents/mate",
      conversationId: "m1",
      publicConversationPath: "/api/flue/mates/m1",
      subpath: [],
      initialData: { name: "Ada" },
    },
  );
  expect(sent).toEqual({ kind: "user", body: "hi", idempotencyKey: "k1", mac: { id: "mac1" }, initialData: { name: "Ada" } });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual(conflict);
});
