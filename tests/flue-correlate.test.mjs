import { expect, test } from "bun:test";
import { createCorrelator } from "../apps/agents/flue/src/correlate.ts";

// A sub-agent's events often carry no instanceId, and every agent in the
// process shares session names ("default"), so its events must be traced to
// their chat through unique ids only (apps/agents/flue/src/correlate.ts). This
// is what sent one chat's app-builder activity to another.

// What Flue emits: the parent session stamps its conversationId, session name
// and active turn; a task's events carry its taskId and the child's
// conversation and session.
const lead = (instanceId, conv, turnId, type = "tool_start") => ({ type, instanceId, conversationId: conv, session: "default", turnId });
const taskStart = (turnId, taskId, childConv) => ({ type: "task_start", taskId, turnId, conversationId: childConv, session: `task:default:${taskId}`, parentSession: "default" });
const inTask = (taskId, childConv, type = "thinking_delta") => ({ type, taskId, conversationId: childConv, session: `task:default:${taskId}`, parentSession: "default" });

test("a sub-agent's events belong to the chat that started it, whoever spoke last", () => {
  const { resolveInstance } = createCorrelator();
  expect(resolveInstance(lead("chat-a", "conv_a", "turn_a"))).toBe("chat-a");
  expect(resolveInstance(taskStart("turn_a", "task_1", "conv_child_1"))).toBe("chat-a");
  // Another chat speaks in between: it must not take over A's sub-agent.
  expect(resolveInstance(lead("chat-b", "conv_b", "turn_b"))).toBe("chat-b");
  expect(resolveInstance(inTask("task_1", "conv_child_1"))).toBe("chat-a");
  expect(resolveInstance({ type: "turn", conversationId: "conv_child_1", turnId: "turn_child_1" })).toBe("chat-a");
  expect(resolveInstance({ type: "turn_request", turnId: "turn_child_1" })).toBe("chat-a");
});

test("two chats' sub-agents running at once stay apart", () => {
  const { resolveInstance } = createCorrelator();
  resolveInstance(lead("chat-a", "conv_a", "turn_a"));
  resolveInstance(lead("chat-b", "conv_b", "turn_b"));
  resolveInstance(taskStart("turn_a", "task_a", "conv_ca"));
  resolveInstance(taskStart("turn_b", "task_b", "conv_cb"));
  expect(resolveInstance(inTask("task_a", "conv_ca"))).toBe("chat-a");
  expect(resolveInstance(inTask("task_b", "conv_cb"))).toBe("chat-b");
});

test("a session name alone links nothing", () => {
  const { resolveInstance } = createCorrelator();
  resolveInstance(lead("chat-a", "conv_a", "turn_a"));
  expect(resolveInstance({ type: "thinking_delta", session: "default", parentSession: "default" })).toBeNull();
  expect(resolveInstance(inTask("task_unknown", "conv_unknown"))).toBeNull();
});

test("a task_start that carries its instance links its task too", () => {
  const { resolveInstance } = createCorrelator();
  expect(resolveInstance({ ...taskStart("turn_x", "task_x", "conv_cx"), instanceId: "chat-c" })).toBe("chat-c");
  expect(resolveInstance(inTask("task_x", "conv_cx"))).toBe("chat-c");
});
