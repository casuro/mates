import type { FlueConversationMessage } from "@flue/react";
import type { AgentMoment } from "./project-transcript";
import { glimpse } from "./tool-facts";

// What a mate's work reads as, in words: each tool as a step of a narrated
// trail, the one line that says what it is doing now, and which messages
// belong in this window at all. Pure, and shared with the iPhone app
// (README.md in this folder); each app pairs these words with its own icons.

/** How a tool call reads while it runs and once it is done. */
export const MATE_TOOL_LABELS = {
  write: { running: "Writing a file", done: "Wrote a file" },
  edit: { running: "Editing a file", done: "Edited a file" },
  read: { running: "Reading a file", done: "Read a file" },
  bash: { running: "Running a command", done: "Ran a command" },
  grep: { running: "Searching files", done: "Searched files" },
  glob: { running: "Searching files", done: "Searched files" },
  browser_open: { running: "Opening a page", done: "Opened" },
  browser_look: { running: "Reading the page", done: "Read the page" },
  browser_click: { running: "Clicking", done: "Clicked" },
  browser_type: { running: "Typing", done: "Typed" },
  browser_press: { running: "Pressing a key", done: "Pressed" },
  browser_scroll: { running: "Scrolling", done: "Scrolled" },
  browser_wait: { running: "Waiting", done: "Waited" },
  browser_back: { running: "Going back", done: "Went back" },
  browser_tabs: { running: "Checking tabs", done: "Checked tabs" },
  schedule_routine: { running: "Scheduling a routine", done: "Routine scheduled" },
  list_routines: { running: "Checking routines", done: "Checked routines" },
  cancel_routine: { running: "Removing a routine", done: "Routine removed" },
  generate_image: { running: "Making a picture", done: "Made a picture" },
  list_apps: { running: "Checking your apps", done: "Checked your apps" },
  app_details: { running: "Looking at the app", done: "Looked at the app" },
  build_app: { running: "Starting the app", done: "Started the app" },
  change_app: { running: "Working on the app", done: "Changed the app" },
  manage_app: { running: "Updating the app", done: "Updated the app" },
  lesson_list: { running: "Looking at your lessons", done: "Looked at your lessons" },
  lesson_read: { running: "Reading a lesson", done: "Read a lesson" },
  lesson_write: { running: "Writing a lesson", done: "Wrote a lesson" },
  share_copy_read: { running: "Looking at its copy to share", done: "Looked at its copy to share" },
  share_copy_write: { running: "Preparing a copy to share", done: "Prepared a copy to share" },
} as const satisfies Record<string, { running: string; done: string }>;

export type MateTool = keyof typeof MATE_TOOL_LABELS;

export function isMateTool(toolName: string): toolName is MateTool {
  return Object.hasOwn(MATE_TOOL_LABELS, toolName);
}

function hostOf(url: unknown): string {
  if (typeof url !== "string") return "";
  try {
    return new URL(url.startsWith("http") ? url : `https://${url}`).host.replace(/^www\./, "");
  } catch {
    return glimpse(url, 40);
  }
}

/** The glanceable detail for a row: a host, what was typed, a file name. */
export function mateToolDetail(toolName: string, args: Record<string, unknown>): string {
  switch (toolName) {
    case "browser_open":
      return hostOf(args.url);
    case "browser_type":
      return typeof args.text === "string" ? glimpse(args.text, 44) : "";
    case "browser_press":
      return typeof args.key === "string" ? args.key : "";
    case "browser_wait":
      return typeof args.seconds === "number" ? `${args.seconds}s` : "";
    case "schedule_routine":
    case "cancel_routine":
    case "lesson_write":
      return typeof args.title === "string" ? glimpse(args.title, 44) : "";
    case "build_app":
      return typeof args.name === "string" ? glimpse(args.name, 44) : "";
    case "manage_app":
      return typeof args.action === "string" ? args.action.replaceAll("_", " ") : "";
    case "write":
    case "edit":
    case "read":
      return typeof args.path === "string" ? (args.path.split("/").pop() ?? "") : "";
    case "bash":
      return typeof args.command === "string" ? glimpse(args.command, 44) : "";
    default:
      return "";
  }
}

/** The one line that says what a busy mate is doing right now. */
export function mateLiveStatus(messages: FlueConversationMessage[], name: string): string {
  const last = [...messages].reverse().find((m) => m.role !== "system");
  if (!last || last.role === "user") return `Waiting for ${name}…`;
  // Helpers at work say so, and how many: they are what the turn is waiting on.
  const helpers = last.parts.filter((part) => part.type === "dynamic-tool" && part.toolName === "task" && part.state === "input-available").length;
  if (helpers > 0) return `${helpers} ${helpers === 1 ? "helper" : "helpers"} researching…`;
  for (let i = last.parts.length - 1; i >= 0; i--) {
    const part = last.parts[i];
    if (part.type === "dynamic-tool" && part.state === "input-available") {
      return `${isMateTool(part.toolName) ? MATE_TOOL_LABELS[part.toolName].running : "Working"}…`;
    }
    if (part.type === "reasoning" && part.state === "streaming") return "Thinking…";
    if (part.type === "text" && part.state === "streaming") return "Replying…";
  }
  return "Working…";
}

/** What a mid-turn message is doing right now, read off its newest part. */
export function mateMoment(message: FlueConversationMessage): AgentMoment | undefined {
  for (let i = message.parts.length - 1; i >= 0; i--) {
    const part = message.parts[i];
    if (part.type === "dynamic-tool" && part.state !== "output-available" && part.state !== "output-error") return "acting";
    if (part.type === "reasoning" && part.state === "streaming") return "thinking";
    if (part.type === "text" && part.state === "streaming") return "replying";
  }
  return undefined;
}

/**
 * The conversation without what was said on Telegram or Slack: a
 * conversation held there stays there. The mate stamps `channel` on every
 * reply that started in one of them; the message it answered carries no
 * metadata but shares the reply's submissionId, so both halves of the
 * exchange are dropped together. Everything the mate knows is still in its
 * memory - only this window's view changes.
 */
export function withoutOtherChannels(messages: FlueConversationMessage[]): FlueConversationMessage[] {
  const elsewhere = new Set<string>();
  for (const m of messages) {
    if ((m.metadata?.channel === "telegram" || m.metadata?.channel === "slack") && m.submissionId) elsewhere.add(m.submissionId);
  }
  return elsewhere.size === 0 ? messages : messages.filter((m) => !(m.submissionId && elsewhere.has(m.submissionId)));
}
