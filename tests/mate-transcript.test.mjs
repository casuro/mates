import { expect, test } from "bun:test";
import { answersOnly, applyEdits, editTurn, parseEdit } from "../apps/web/src/lib/mate-chat/transcript.ts";

// Editing a message in a mate's chat: an edit is a new turn naming the
// message it replaces, and the chat draws the conversation as if it had
// gone that way.

const user = (id, text) => ({ id, role: "user", parts: [{ type: "text", text }] });
const mate = (id, text) => ({ id, role: "assistant", parts: [{ type: "text", text }] });
const texts = (messages) => messages.map((m) => m.parts[0].text);

test("an edit turn round-trips its target and new text", () => {
  expect(parseEdit(editTurn("m1", "Book it for 3pm\n\nthanks"))).toEqual({ sourceId: "m1", text: "Book it for 3pm\n\nthanks" });
  expect(parseEdit("just a message")).toBeNull();
});

test("editing an earlier message drops everything from it up to the edit", () => {
  const view = applyEdits([
    user("u1", "Hi"),
    mate("a1", "Hello"),
    user("u2", "Book 2pm"),
    mate("a2", "Booked 2pm"),
    user("u3", "Also email Sam"),
    mate("a3", "Emailed"),
    user("u4", editTurn("u2", "Book 3pm")),
    mate("a4", "Booked 3pm"),
  ]);
  expect(texts(view)).toEqual(["Hi", "Hello", "Book 3pm", "Booked 3pm"]);
  // The edit keeps its own id, so it can be edited in turn.
  expect(view[2].id).toBe("u4");
});

test("an edit of an edit replaces the edit", () => {
  const view = applyEdits([
    user("u1", "Book 2pm"),
    mate("a1", "Booked 2pm"),
    user("u2", editTurn("u1", "Book 3pm")),
    mate("a2", "Booked 3pm"),
    user("u3", editTurn("u2", "Book 4pm")),
    mate("a3", "Booked 4pm"),
  ]);
  expect(texts(view)).toEqual(["Book 4pm", "Booked 4pm"]);
});

test("an edit whose original is out of view shows as a plain message", () => {
  const view = applyEdits([user("u9", editTurn("gone", "Book 3pm")), mate("a9", "Booked 3pm")]);
  expect(texts(view)).toEqual(["Book 3pm", "Booked 3pm"]);
});

test("trying again resends a message and draws like an edit", () => {
  const retry = editTurn("u1", "Book 2pm", "retry");
  expect(retry).toContain("try that again");
  const view = applyEdits([user("u1", "Book 2pm"), mate("a1", "Failed"), user("u2", retry), mate("a2", "Booked 2pm")]);
  expect(texts(view)).toEqual(["Book 2pm", "Booked 2pm"]);
});

test("the answers-only view keeps each reply's last text and its other parts", () => {
  const reply = {
    id: "a1",
    role: "assistant",
    parts: [
      { type: "text", text: "Opening the calendar." },
      { type: "tool-call", toolCallId: "t1" },
      { type: "text", text: "All pages checked." },
      { type: "reasoning", text: "thinking" },
      { type: "text", text: "Done: here is the answer." },
    ],
  };
  const [shown, asked] = answersOnly([reply, user("u1", "Hi")]);
  expect(shown.parts.map((p) => p.text ?? p.type)).toEqual(["tool-call", "thinking", "Done: here is the answer."]);
  // The owner's messages are untouched.
  expect(texts([asked])).toEqual(["Hi"]);
});
