import { test, expect, spyOn } from "bun:test";
import { toTelegramHtml as f } from "../apps/agents/flue/src/channels/telegram-format.ts";

test("bold and italic", () => {
  expect(f("**Why it works:** it *lands* naturally")).toBe("<b>Why it works:</b> it <i>lands</i> naturally");
  expect(f("__strong__ and _soft_")).toBe("<b>strong</b> and <i>soft</i>");
});

test("bullets become a bullet character, nesting kept", () => {
  expect(f("- one\n- two\n  - nested")).toBe("• one\n• two\n  • nested");
  expect(f("* star bullet")).toBe("• star bullet");
});

test("headings become bold lines", () => {
  expect(f("### Verdict")).toBe("<b>Verdict</b>");
  expect(f("# Top ##")).toBe("<b>Top</b>");
});

test("inline code, and code wins over emphasis inside it", () => {
  expect(f("run `a*b*c` now")).toBe("run <code>a*b*c</code> now");
});

test("escapes html the text contains, so it can never break markup", () => {
  expect(f("1 < 2 && **x**")).toBe("1 &lt; 2 &amp;&amp; <b>x</b>");
  expect(f("<script>alert(1)</script>")).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
});

test("tables become one line per row, rule dropped, first cell bold", () => {
  const md = "| Name | Score |\n|------|-------|\n| Kimi | 1607 |\n| Simple | 1569 |";
  expect(f(md)).toBe("<b>Name</b>: Score\n<b>Kimi</b>: 1607\n<b>Simple</b>: 1569");
});

test("snake_case and filenames are not italic", () => {
  expect(f("open my_file_name.md and run_this")).toBe("open my_file_name.md and run_this");
});

test("fenced code is verbatim in pre, no inline formatting", () => {
  expect(f("```\nx = **not bold**\n```")).toBe("<pre>x = **not bold**</pre>");
});

test("numbered lists keep their numbers", () => {
  expect(f("1. **Episode** - best\n2. World")).toBe("1. <b>Episode</b> - best\n2. World");
});

test("an unbalanced marker is left alone rather than producing an unbalanced tag", () => {
  expect(f("this is **not closed")).toBe("this is **not closed");
  expect(f("a * b * c")).toBe("a * b * c");
  expect(f("5 * 3 = 15")).toBe("5 * 3 = 15");
  expect(f("x * y and p * q")).toBe("x * y and p * q");
  // but real emphasis, with no inner space, still works
  expect(f("a *real* one")).toBe("a <i>real</i> one");
});

test("plain text is unchanged", () => {
  expect(f("Hey Noor! How can I help you today?")).toBe("Hey Noor! How can I help you today?");
});

import * as telegram from "../apps/agents/flue/src/channels/telegram.ts";

const { chunkHtml } = telegram;

test("a chunk cut never lands inside an open tag pair", () => {
  // Filler, then a bold span long enough that a naive cut at 100 lands inside it.
  const md = "x".repeat(60) + " **" + "bold-word ".repeat(12).trim() + "** tail";
  const html = f(md);
  const parts = chunkHtml(html, 100);
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts) {
    expect((part.match(/<b>/g) ?? []).length).toBe((part.match(/<\/b>/g) ?? []).length);
  }
  // Nothing lost or duplicated across the split. A span that straddles a
  // cut is closed at the seam and reopened after it, so the tags differ by
  // design; the text underneath must not.
  const strip = (t) => t.replace(/<\/?b>/g, "").replace(/\s+/g, " ").trim();
  expect(strip(parts.join(" "))).toBe(strip(html));
});

test("short html is one chunk, untouched", () => {
  expect(chunkHtml("<b>hi</b> there", 100)).toEqual(["<b>hi</b> there"]);
});

test("a normal reply refreshes the persistent mate switcher", async () => {
  const sendMessage = spyOn(telegram.client, "sendMessage").mockResolvedValue({ message_id: 42 });
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await telegram.send(987654, "Mate 1", "A fresh reply", [
      { mateId: "mate-1", name: "Mate 1" },
      { mateId: "mate-2", name: "Mate 2" },
    ]);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][2]).toMatchObject({
      parse_mode: "HTML",
      reply_markup: {
        keyboard: [[{ text: "Mate 1" }, { text: "Mate 2" }]],
        resize_keyboard: true,
        is_persistent: true,
      },
    });
  } finally {
    sendMessage.mockRestore();
    log.mockRestore();
  }
});

test("Telegram never deduplicates by message text", async () => {
  const sendMessage = spyOn(telegram.client, "sendMessage").mockResolvedValue({ message_id: 42 });
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    expect(await telegram.send(987655, "Mate", "hi")).toBe(42);
    expect(await telegram.send(987655, "Mate", "hi")).toBe(42);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  } finally {
    sendMessage.mockRestore();
    log.mockRestore();
  }
});

test("tool retries reuse one send, while another routine occurrence can say the same thing", async () => {
  const glue = await import("../apps/agents/flue/src/glue.ts");
  const convexClient = spyOn(glue, "convexClient").mockReturnValue({
    query: async () => ({ mates: [{ mateId: "mate-1", name: "Mate" }] }),
  });
  const glueSecret = spyOn(glue, "glueSecret").mockReturnValue("test");
  const sendMessage = spyOn(telegram.client, "sendMessage").mockResolvedValue({ message_id: 42 });
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  const durableStep = () => {
    const recorded = new Map();
    return { do: async (name, fn) => {
      if (!recorded.has(name)) recorded.set(name, await fn());
      return recorded.get(name);
    } };
  };
  try {
    const first = telegram.postTelegramMessage(123, "mate-1", "Mate", "r1:100");
    expect(first.durable).toBe(true);
    const firstStep = durableStep();
    await first.run({ toolCallId: "call-one", data: { text: "hi" }, step: firstStep });
    await first.run({ toolCallId: "call-one", data: { text: "hi" }, step: firstStep });
    const second = telegram.postTelegramMessage(123, "mate-1", "Mate", "r1:200");
    await second.run({ toolCallId: "call-two", data: { text: "hi" }, step: durableStep() });
    expect(sendMessage).toHaveBeenCalledTimes(2);
  } finally {
    convexClient.mockRestore();
    glueSecret.mockRestore();
    sendMessage.mockRestore();
    log.mockRestore();
  }
});

test("a failed Telegram send is reported and can be retried", async () => {
  const sendMessage = spyOn(telegram.client, "sendMessage")
    .mockRejectedValueOnce(new Error("Telegram unavailable"))
    .mockResolvedValue({ message_id: 43 });
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await expect(telegram.send(987656, "Mate", "retry me")).rejects.toThrow("Telegram unavailable");
    expect(await telegram.send(987656, "Mate", "retry me")).toBe(43);
  } finally {
    sendMessage.mockRestore();
    log.mockRestore();
  }
});

test("a durable retry resumes after an already sent Telegram chunk", async () => {
  const glue = await import("../apps/agents/flue/src/glue.ts");
  const convexClient = spyOn(glue, "convexClient").mockReturnValue({ query: async () => ({ mates: [{ mateId: "mate-1", name: "Mate" }] }) });
  const glueSecret = spyOn(glue, "glueSecret").mockReturnValue("test");
  const sendMessage = spyOn(telegram.client, "sendMessage")
    .mockResolvedValueOnce({ message_id: 41 })
    .mockRejectedValueOnce(new Error("Telegram unavailable"))
    .mockResolvedValue({ message_id: 42 });
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  const recorded = new Map();
  const step = { do: async (name, fn) => {
    if (!recorded.has(name)) recorded.set(name, await fn());
    return recorded.get(name);
  } };
  try {
    const tool = telegram.postTelegramMessage(123, "mate-1", "Mate");
    const input = { data: { text: "word ".repeat(1000) }, step };
    await expect(tool.run(input)).rejects.toThrow("Telegram unavailable");
    await tool.run(input);
    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(sendMessage.mock.calls[0][1]).not.toBe(sendMessage.mock.calls[2][1]);
  } finally {
    convexClient.mockRestore(); glueSecret.mockRestore(); sendMessage.mockRestore(); log.mockRestore();
  }
});

test("a completed assistant message without correlation ids still reaches Telegram", async () => {
  const glue = await import("../apps/agents/flue/src/glue.ts");
  const convexClient = spyOn(glue, "convexClient").mockReturnValue({ query: async () => ({ mates: [{ mateId: "mate-1", name: "Mate" }] }) });
  const glueSecret = spyOn(glue, "glueSecret").mockReturnValue("test");
  const sendMessage = spyOn(telegram.client, "sendMessage").mockResolvedValue({ message_id: 50 });
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    telegram.relayTelegramMessage("mate-1", { chatId: 123, mateName: "Mate" }, { message: { role: "assistant", content: "hello" } });
    await Bun.sleep(0);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  } finally {
    convexClient.mockRestore(); glueSecret.mockRestore(); sendMessage.mockRestore(); log.mockRestore();
  }
});

test("an unlinked Telegram chat receives no delayed mate message", async () => {
  const glue = await import("../apps/agents/flue/src/glue.ts");
  const convexClient = spyOn(glue, "convexClient").mockReturnValue({ query: async () => null });
  const glueSecret = spyOn(glue, "glueSecret").mockReturnValue("test");
  const sendMessage = spyOn(telegram.client, "sendMessage").mockResolvedValue({ message_id: 44 });
  try {
    const tool = telegram.postTelegramMessage(987657, "mate-1", "Mate");
    await expect(tool.run({ data: { text: "private update" }, step: { do: (_name, fn) => fn() } })).rejects.toThrow(/no longer linked/i);
    expect(sendMessage).not.toHaveBeenCalled();
  } finally {
    convexClient.mockRestore();
    glueSecret.mockRestore();
    sendMessage.mockRestore();
  }
});

test("Telegram message content is not written to server logs", async () => {
  const logs = [];
  const log = spyOn(console, "log").mockImplementation((...parts) => logs.push(parts.join(" ")));
  const sendMessage = spyOn(telegram.client, "sendMessage").mockResolvedValue({ message_id: 45 });
  try {
    await telegram.send(987658, "Mate", "private account number 1234");
    expect(logs.join(" ")).not.toContain("private account number 1234");
  } finally {
    log.mockRestore();
    sendMessage.mockRestore();
  }
});
