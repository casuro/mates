import { expect, test } from "bun:test";
import { projectAgentTranscript } from "../apps/web/src/lib/mate-chat/project-transcript.ts";

// A message sent while the builder works joins its running reply, and Flue
// lists it after the whole reply. The builder keeps one data-delivery part
// listing each joined message and the tool call it followed
// (apps/agents/flue/src/agents/assessment-builder.ts); the chat shows each one
// right after that call.

const user = (id, text) => ({ id, role: "user", purpose: "user", display: "visible", parts: [{ type: "text", text, state: "done" }] });
const reply = (id, parts) => ({ id, role: "assistant", purpose: "assistant", display: "visible", parts });
const say = (text) => ({ type: "text", text, state: "done" });
const tool = (id, toolName = "edit") => ({ type: "dynamic-tool", toolName, toolCallId: id, state: "output-available", input: {}, output: "ok" });
const joined = (...entries) => ({ type: "data-delivery", data: { joined: entries.map(([text, after]) => ({ text, after })) } });
const dataFor = (agent) => ({ agent });
const opts = { leadKey: "builder", dataFor, deliveryPart: "delivery", includeToolCalls: true };
const shape = (list) =>
  list.map((m) =>
    m.role === "user" ? `user:${m.content[0].text}` : m.content.slice(1).map((c) => (c.type === "tool-call" ? c.toolCallId : c.text)).join("|"),
  );

test("two messages sent mid-run each show after the step they followed", () => {
  const transcript = [
    user("u1", "Add a line under the facts."),
    reply("a1", [say("Adding it."), tool("t1"), say("Checking."), tool("t2"), say("Renaming."), tool("t3"), say("Graying."), tool("t4"), joined(["Rename the button.", "t2"], ["Gray the facts.", "t3"])]),
    user("u2", "Rename the button."),
    user("u3", "Gray the facts."),
  ];
  expect(shape(projectAgentTranscript(transcript, opts).list)).toEqual([
    "user:Add a line under the facts.",
    "Adding it.|t1|Checking.|t2",
    "user:Rename the button.",
    "Renaming.|t3",
    "user:Gray the facts.",
    "Graying.|t4",
  ]);
});

test("two messages that joined at the same step keep their order", () => {
  const transcript = [
    user("u1", "Go."),
    reply("a1", [tool("t1"), say("Both done."), joined(["First.", "t1"], ["Second.", "t1"])]),
    user("u2", "First."),
    user("u3", "Second."),
  ];
  expect(shape(projectAgentTranscript(transcript, opts).list)).toEqual(["user:Go.", "t1", "user:First.", "user:Second.", "Both done."]);
});

test("without the option, a marker, or a known anchor, the message stays after the reply", () => {
  const base = [user("u1", "Go."), reply("a1", [tool("t1"), say("Done.")]), user("u2", "Also this.")];
  const expected = ["user:Go.", "t1|Done.", "user:Also this."];
  expect(shape(projectAgentTranscript(base, { ...opts, deliveryPart: undefined }).list)).toEqual(expected);
  expect(shape(projectAgentTranscript(base, opts).list)).toEqual(expected);
  const unknownAnchor = [base[0], reply("a1", [tool("t1"), say("Done."), joined(["Also this.", "t9"])]), base[2]];
  expect(shape(projectAgentTranscript(unknownAnchor, opts).list)).toEqual(expected);
});

test("a surface that hides work drops a work-only block before a joined message", () => {
  const transcript = [
    user("u1", "Go."),
    reply("a1", [tool("t1"), tool("t2"), say("Done."), joined(["Also this.", "t2"])]),
    user("u2", "Also this."),
  ];
  expect(shape(projectAgentTranscript(transcript, { ...opts, workHidden: true }).list)).toEqual(["user:Go.", "user:Also this.", "Done."]);
  expect(shape(projectAgentTranscript(transcript, opts).list)).toEqual(["user:Go.", "t1|t2", "user:Also this.", "Done."]);
});
