import { expect, test } from "bun:test";
import { projectAgentTranscript } from "../apps/web/src/lib/mate-chat/project-transcript.ts";
import { answersOnly } from "../apps/web/src/lib/mate-chat/transcript.ts";
import { appCardStatus } from "../apps/web/src/lib/mate-chat/app-cards.ts";
import { threadRows, workSummary } from "../apps/mobile/src/lib/thread-rows.ts";

// The phone draws a mate's thread from the same projection the web chat
// uses (apps/web/src/lib/mate-chat), folded into rows: what the owner said,
// what the mate answered, and one line for each stretch of work between.

const user = (id, text) => ({ id, role: "user", purpose: "user", display: "visible", parts: [{ type: "text", text, state: "done" }] });
const reply = (id, parts) => ({ id, role: "assistant", purpose: "assistant", display: "visible", parts });
const say = (text) => ({ type: "text", text, state: "done" });
const think = (text) => ({ type: "reasoning", text, state: "done" });
const tool = (id, toolName, input = {}, state = "output-available") => ({
  type: "dynamic-tool", toolName, toolCallId: id, state, input,
  ...(state === "output-available" ? { output: "ok" } : state === "output-error" ? { errorText: "boom" } : {}),
});
const project = (transcript, options = {}) =>
  projectAgentTranscript(transcript, { leadKey: "mate", includeToolCalls: true, runs: true, dataFor: (agent) => ({ agent }), ...options }).list;
const kinds = (rows) => rows.map((row) => row.kind);

test("a turn reads as the owner's message, the work, then the answer", () => {
  const rows = threadRows(project([
    user("u1", "Find the docs."),
    reply("a1", [think("Where would they be?"), tool("t1", "browser_open", { url: "https://www.example.com/docs" }), tool("t2", "browser_look"), say("Here they are.")]),
  ]));
  expect(kinds(rows)).toEqual(["user", "work", "answer"]);
  expect(rows[0]).toMatchObject({ text: "Find the docs.", images: [] });
  expect(rows[1].steps.map((step) => step.kind)).toEqual(["thought", "tool", "tool"]);
  expect(rows[1].steps[1]).toMatchObject({ label: "Opened", detail: "example.com", state: "done" });
  expect(rows[1].running).toBe(false);
  expect(rows[2].text).toBe("Here they are.");
});

test("work on either side of an answer stays in its own stretch", () => {
  const rows = threadRows(project([
    reply("a1", [tool("t1", "read", { path: "/tmp/a.txt" }), say("Read it."), tool("t2", "bash", { command: "ls" }), say("Listed.")]),
  ]));
  expect(kinds(rows)).toEqual(["work", "answer", "work", "answer"]);
  expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
});

test("a tool still running says so, and a failed one says it failed", () => {
  const rows = threadRows(project([
    reply("a1", [tool("t1", "browser_click", {}, "output-error"), tool("t2", "browser_open", { url: "casuro.ai" }, "input-available")]),
  ]));
  expect(rows[0].running).toBe(true);
  expect(rows[0].steps.map((step) => [step.label, step.state])).toEqual([
    ["Clicked - failed", "failed"],
    ["Opening a page…", "running"],
  ]);
  expect(workSummary(rows[0].steps)).toEqual({ label: "Opening a page…", detail: "casuro.ai", count: 2 });
});

test("a tool with no words of its own goes by its name", () => {
  const rows = threadRows(project([reply("a1", [tool("t1", "web_search", { query: "expo" })])]));
  expect(rows[0].steps[0]).toMatchObject({ label: "Web search", detail: "" });
});

test("a reply that launched helpers shows them as one run, and each helper when the work is shown", () => {
  const transcript = [reply("a1", [tool("k1", "task", { agent: "researcher", description: "Pricing" }), tool("k2", "task", { agent: "researcher" }, "input-available"), say("Done.")])];
  const shown = threadRows(project(transcript));
  expect(kinds(shown)).toEqual(["run", "helper", "helper", "answer"]);
  expect(shown[0]).toMatchObject({ helpers: 2 });
  expect(shown.slice(1, 3).map((row) => [row.name, row.state])).toEqual([["Pricing", "done"], ["researcher", "running"]]);
  const hidden = threadRows(project(transcript, { workHidden: true }));
  expect(kinds(hidden)).toEqual(["run", "answer"]);
});

test("thinking alone is still a line of work", () => {
  const rows = threadRows(project([reply("a1", [think("Hmm."), say("Yes.")])]));
  expect(kinds(rows)).toEqual(["work", "answer"]);
  expect(workSummary(rows[0].steps)).toEqual({ label: "Thought it through", detail: "", count: 0 });
});

test("empty text draws nothing", () => {
  expect(threadRows(project([user("u1", "  "), reply("a1", [say("  ")])]))).toEqual([]);
});

test("an exchange a while after the last one is headed by its time", () => {
  const minutes = (n) => 1_700_000_000_000 + n * 60_000;
  const sentAt = new Map([["u1", minutes(0)], ["u2", minutes(10)], ["u3", minutes(45)]]);
  const rows = threadRows(project([
    user("u1", "First."), reply("a1", [say("One.")]),
    user("u2", "Soon after."), reply("a2", [say("Two.")]),
    user("u3", "Much later."), reply("a3", [say("Three.")]),
  ]), sentAt);
  expect(kinds(rows)).toEqual(["time", "user", "answer", "user", "answer", "time", "user", "answer"]);
  expect(rows[0].at).toBe(minutes(0));
  expect(rows[5].at).toBe(minutes(45));
});

test("a message with no known time gets no divider", () => {
  expect(kinds(threadRows(project([user("u1", "Hi.")]), new Map()))).toEqual(["user"]);
});

// ---- an app's card ----------------------------------------

const appCall = (id, toolName, answer, input = {}) => ({ ...tool(id, toolName, input), output: { output: JSON.stringify(answer) } });

test("an app's card comes after the answer of the last reply that dealt with it", () => {
  const rows = threadRows(project([
    user("u1", "Build me a waitlist."),
    reply("a1", [appCall("t1", "build_app", { done: true, appId: "app1" }), say("On it.")]),
    user("u2", "Make it blue."),
    reply("a2", [appCall("t2", "change_app", { done: true, appId: "app1" }), say("Done.")]),
    user("u3", "Thanks."),
    reply("a3", [say("Any time.")]),
  ]));
  expect(kinds(rows)).toEqual(["user", "work", "answer", "user", "work", "answer", "app", "user", "answer"]);
  expect(rows[6]).toEqual({ kind: "app", id: "app-app1", appId: "app1", github: false });
});

test("two apps in one reply get a card each", () => {
  const rows = threadRows(project([
    reply("a1", [appCall("t1", "app_details", { id: "app1" }), appCall("t2", "app_details", { id: "app2" }), appCall("t3", "app_details", { id: "app1" }), say("Both are up.")]),
  ]));
  expect(rows.filter((row) => row.kind === "app").map((row) => row.appId)).toEqual(["app1", "app2"]);
});

test("the card is there with the mate's working hidden", () => {
  const transcript = [
    user("u1", "Build me a waitlist."),
    reply("a1", [think("A form."), say("Let me see."), appCall("t1", "build_app", { done: true, appId: "app1" }), say("On it.")]),
  ];
  const rows = threadRows(project(answersOnly(transcript), { workHidden: true }));
  expect(rows.filter((row) => row.kind === "answer").map((row) => row.text)).toEqual(["On it."]);
  expect(rows.at(-1)).toMatchObject({ kind: "app", appId: "app1" });
});

test("the card stays when the owner writes while the mate works, with its working hidden", () => {
  const rows = threadRows(project([
    user("u1", "Build me a waitlist."),
    reply("a1", [
      appCall("t1", "build_app", { done: true, appId: "app1" }),
      say("On it."),
      { type: "data-delivery", data: { joined: [{ text: "Make it blue.", after: "t1" }] } },
    ]),
    user("u2", "Make it blue."),
  ], { workHidden: true, deliveryPart: "delivery" }));
  expect(rows.filter((row) => row.kind === "app").map((row) => row.appId)).toEqual(["app1"]);
});

test("a call still running or refused has no app to draw yet", () => {
  const rows = threadRows(project([
    reply("a1", [tool("t1", "build_app", {}, "input-available"), tool("t2", "change_app", {}, "output-error")]),
  ]));
  expect(kinds(rows)).toEqual(["work"]);
});

test("asking for GitHub puts its button on the card", () => {
  const rows = threadRows(project([
    reply("a1", [appCall("t1", "manage_app", { done: false, appId: "app1" }, { app: "app1", action: "connect_github" }), say("Press Connect GitHub.")]),
  ]));
  expect(rows.at(-1)).toMatchObject({ kind: "app", github: true });
});

test("how an app is doing, in the words both cards use", () => {
  const says = (over) => {
    const { words, tone } = appCardStatus({
      status: "draft", visibility: "private", builder: "idle", built: false, unpublishedChanges: false,
      lastPublish: null, publicCheck: null, takenDown: null, setupError: null, ...over,
    });
    return [words, tone];
  };
  expect(says({})).toEqual(["Not built yet", "quiet"]);
  expect(says({ builder: "being set up" })).toEqual(["Setting up", "busy"]);
  expect(says({ builder: "being set up", setupError: "x" })).toEqual(["Could not be set up", "bad"]);
  expect(says({ setupError: "x" })).toEqual(["Could not be set up", "bad"]);
  expect(says({ builder: "working" })).toEqual(["Being built", "busy"]);
  expect(says({ builder: "working", built: true })).toEqual(["Being changed", "busy"]);
  expect(says({ built: true })).toEqual(["Ready to try, not published", "quiet"]);
  expect(says({ built: true, lastPublish: { version: 2, status: "migrating" } })).toEqual(["Publishing version 2", "busy"]);
  expect(says({ built: true, publicCheck: { state: "checking" } })).toEqual(["Being checked before it goes public", "busy"]);
  expect(says({ status: "live", built: true, lastPublish: { version: 2, status: "live" } })).toEqual(["Published", "good"]);
  expect(says({ status: "live", built: true, visibility: "public", unpublishedChanges: true })).toEqual(["Public, with changes not published yet", "good"]);
  expect(says({ status: "paused", built: true })).toEqual(["Paused", "quiet"]);
  expect(says({ status: "live", takenDown: "spam" })).toEqual(["Taken down by Mates", "bad"]);
});
