import { expect, test } from "bun:test";
import { toSlackMrkdwn as f } from "../apps/agents/flue/src/channels/slack-format.ts";

// The Markdown a mate writes, as Slack renders it (channels/slack-format.ts).
// Only recognised patterns are rewritten; everything else goes through as
// typed, with the three characters Slack reads as markup escaped.

test("bold, italic, strike and code become Slack's markers", () => {
  expect(f("**bold** and __also bold__")).toBe("*bold* and *also bold*");
  expect(f("*italic* and _italic_")).toBe("_italic_ and _italic_");
  expect(f("~~gone~~ and `code`")).toBe("~gone~ and `code`");
  // Bold inside a sentence with italic beside it, in one pass.
  expect(f("**done**: *mostly*")).toBe("*done*: _mostly_");
});

test("what is not emphasis stays as typed", () => {
  expect(f("snake_case and file_names.md")).toBe("snake_case and file_names.md");
  expect(f("5 * 3 * 2")).toBe("5 * 3 * 2");
  expect(f("`**not bold**`")).toBe("`**not bold**`");
});

test("the characters Slack reads as markup are escaped, except in a link it builds", () => {
  expect(f("a < b & c > d")).toBe("a &lt; b &amp; c &gt; d");
  expect(f("<@U123> is not a mention")).toBe("&lt;@U123&gt; is not a mention");
  expect(f("see [the doc](https://x.test/a?b=1&c=2)")).toBe("see <https://x.test/a?b=1&c=2|the doc>");
});

test("headings, bullets, numbered lists and quotes", () => {
  expect(f("## Plan\n- one\n  - nested\n* two\n1. first\n2) second")).toBe(
    "*Plan*\n• one\n  • nested\n• two\n1. first\n2) second",
  );
  expect(f("> a **quoted** line")).toBe("> a *quoted* line");
});

test("a table is one line per row; a fence is kept and only escaped", () => {
  expect(f("| Name | Status |\n|---|---|\n| API | **up** |\n| Web | down |")).toBe(
    "*Name*: Status\n*API*: *up*\n*Web*: down",
  );
  expect(f("```\nif (a < b) **x**\n```")).toBe("```\nif (a &lt; b) **x**\n```");
  // An unclosed fence is closed, so the rest of the message is not swallowed.
  expect(f("```\ncode")).toBe("```\ncode\n```");
});

test("emoji shortcodes and plain text pass through untouched", () => {
  expect(f("done :white_check_mark:")).toBe("done :white_check_mark:");
  expect(f("")).toBe("");
});
