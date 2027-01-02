import { afterAll, beforeAll, expect, test } from "bun:test";
import { deleteMine } from "../apps/web/convex/core/users/deletion.ts";
import * as lessons from "../apps/web/convex/lessons/lessons.ts";
import * as links from "../apps/web/convex/lessons/shared.ts";
import { GET } from "../apps/web/src/app/api/lesson/[token]/route.ts";
import { lessonSteps } from "../apps/web/src/lib/lesson-steps.ts";
import { begun, follow, isChanged, newest, saved, tidy, writeOrCopy } from "../apps/web/src/components/lessons/writing.ts";
import { keepsAll } from "../apps/web/src/components/lessons/kept.ts";
import { openInMates, startInMates } from "../apps/web/src/lib/lesson-links.ts";
import { stepsOf } from "../apps/desktop/electron/lessons.cjs";
import { backend } from "./events-reads-db.mjs";

// Lessons: whose they are, what a link to one answers and when it stops, and
// that the page finds the steps the Mac app teaches.

const KEY = "0b9f6a52-3c1d-4a57-9a55-1f0e7c2d4b6a";
const LESSON = { title: "Make a list", description: "Your first.", body: "1. Open Notes\n2. Type" };
const SECRET = "the servers own";
const kept = { fetch: globalThis.fetch, secret: process.env.FLUE_AGENT_SECRET, url: process.env.NEXT_PUBLIC_CONVEX_URL };
beforeAll(() => Object.assign(process.env, { FLUE_AGENT_SECRET: SECRET, NEXT_PUBLIC_CONVEX_URL: "https://stand-in.convex.cloud" }));
afterAll(() => {
  globalThis.fetch = kept.fetch;
  for (const [name, value] of [["FLUE_AGENT_SECRET", kept.secret], ["NEXT_PUBLIC_CONVEX_URL", kept.url]]) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

function world() {
  let who = null;
  const b = backend({ users: ["noor", "sam"].map((name) => ({ clerkId: name, email: `${name}@example.com`, firstName: name, syncedAt: 1 })) }, { identity: () => who && { subject: who } });
  const as = (name) => async (fn, args = {}) => ((who = name), await fn._handler(b.execution(), args));
  return { b, noor: as("noor"), sam: as("sam"), nobody: as(null), read: (token) => as(null)(links.read, { secret: SECRET, token }) };
}

test("a person's lessons are kept for them, shared or not", async () => {
  const { b, noor, sam, nobody } = world();
  expect(await noor(lessons.list)).toEqual([]);
  const { updatedAt } = await noor(lessons.save, { key: KEY, ...LESSON, title: " Make\n a  list " });
  expect(await noor(lessons.list)).toEqual([{ key: KEY, title: "Make a list", description: LESSON.description, token: null, updatedAt }]);
  expect(await noor(lessons.get, { key: KEY })).toEqual({ key: KEY, ...LESSON, token: null, updatedAt });
  await noor(lessons.save, { key: KEY, ...LESSON, body: "1. Other" });
  expect((await noor(lessons.get, { key: KEY })).body).toBe("1. Other");
  expect(b.tables.lessons).toHaveLength(1);
  // Nobody else has them, in the same organization or not.
  expect([await sam(lessons.list), await sam(lessons.get, { key: KEY })]).toEqual([[], null]);
  await sam(lessons.remove, { key: KEY });
  await sam(lessons.save, { key: KEY, ...LESSON, title: "Sam's" });
  expect((await noor(lessons.get, { key: KEY })).title).toBe("Make a list");
  for (const [fn, args] of [[lessons.list], [lessons.get, { key: KEY }], [lessons.save, { key: KEY, ...LESSON }], [lessons.remove, { key: KEY }], [links.share, { key: KEY, ...LESSON }], [links.stop, { key: KEY }]])
    await expect(nobody(fn, args)).rejects.toThrow("signed in");
  expect(await noor(lessons.remove, { key: KEY })).toBeNull();
  expect(await noor(lessons.get, { key: KEY })).toBeNull();
});

test("a shared lesson is read by whoever has its link, and the link shows the newest text", async () => {
  const { noor, read } = world();
  const { token } = await noor(links.share, { key: KEY, ...LESSON });
  expect(token).toMatch(/^[\w-]{43}$/);
  expect(await read(token)).toEqual(LESSON);
  expect(await noor(links.share, { key: KEY, ...LESSON, title: "Shared again" })).toMatchObject({ token });
  expect((await read(token)).title).toBe("Shared again");
  await noor(lessons.save, { key: KEY, ...LESSON, title: "Saved" });
  expect((await read(token)).title).toBe("Saved");
  expect(await noor(lessons.list)).toMatchObject([{ key: KEY, token }]);
});

test("a stopped link is dead at once and the lesson stays; shared again it has a new link", async () => {
  const { noor, read } = world();
  const { token } = await noor(links.share, { key: KEY, ...LESSON });
  expect(await noor(links.stop, { key: KEY })).toBeNull();
  expect(await read(token)).toBeNull();
  expect(await noor(lessons.get, { key: KEY })).toMatchObject({ ...LESSON, token: null });
  expect(await noor(links.stop, { key: KEY })).toBeNull();
  const again = await noor(links.share, { key: KEY, ...LESSON });
  expect(again.token).not.toBe(token);
  expect(await read(token)).toBeNull();
  await noor(lessons.remove, { key: KEY });
  expect(await read(again.token)).toBeNull();
});

test("somebody else neither changes nor stops a link, even with the lesson's key", async () => {
  const { noor, sam, read } = world();
  const { token } = await noor(links.share, { key: KEY, ...LESSON });
  const other = await sam(links.share, { key: KEY, ...LESSON, title: "Mine" });
  expect(other.token).not.toBe(token);
  await sam(links.stop, { key: KEY });
  await sam(lessons.remove, { key: KEY });
  expect(await read(token)).toEqual(LESSON);
});

test("only the server reads by token, a made-up one finds nothing, and the link of somebody removed is dead", async () => {
  const { b, noor, read } = world();
  const { token } = await noor(links.share, { key: KEY, ...LESSON });
  await noor(lessons.save, { key: "not-shared", ...LESSON });
  await expect(noor(links.read, { secret: "a guess", token })).rejects.toThrow("Invalid server secret");
  for (const made of ["x".repeat(43), "", "undefined"]) expect(await read(made)).toBeNull();
  delete b.tables.users[0].clerkId; // as team/people.ts remove does
  expect(await read(token)).toBeNull();
});

test("a lesson has a title and words, none too long", async () => {
  const { b, noor } = world();
  for (const fn of [lessons.save, links.share]) {
    const write = (given) => noor(fn, { key: KEY, ...LESSON, ...given });
    for (const key of ["short", "a".repeat(65), "with a space", "../../secret"]) await expect(write({ key })).rejects.toThrow("not the id of a lesson");
    await expect(write({ title: " \n" })).rejects.toThrow("The title is empty");
    await expect(write({ body: " \n" })).rejects.toThrow("The lesson is empty");
    await expect(write({ title: "a".repeat(121) })).rejects.toThrow("longer than 120");
    await expect(write({ description: "a".repeat(301) })).rejects.toThrow("longer than 300");
    await expect(write({ body: "a".repeat(20_001) })).rejects.toThrow("longer than 20,000");
  }
  expect(b.tables.lessons ?? []).toEqual([]);
  await noor(lessons.save, { key: KEY, title: "a".repeat(120), description: "a".repeat(300), body: "a".repeat(20_000) });
});

test("a text made from an older one replaces nothing, and makes no link", async () => {
  const { b, noor } = world();
  const clock = Date.now;
  Date.now = () => 1_800_000_000_000; // all in the same millisecond
  try {
    for (const fn of [lessons.save, links.share]) {
      const write = (base, title) => noor(fn, { key: KEY, ...LESSON, title, ...(base === undefined ? {} : { base }) });
      const refused = async (base) => {
        const before = structuredClone(b.tables.lessons ?? []);
        const error = await write(base, "Stale").catch((e) => e);
        expect(error.data).toEqual({ code: "lesson_changed", message: "This lesson was changed somewhere else." });
        expect(b.tables.lessons ?? []).toEqual(before);
      };
      await refused(1); // gone
      const first = await write(null, "First");
      await refused(null); // there
      const second = await write(first.updatedAt, "Second");
      expect(second.updatedAt).toBeGreaterThan(first.updatedAt);
      expect((await noor(lessons.get, { key: KEY })).updatedAt).toBe(second.updatedAt);
      await refused(first.updatedAt); // changed
      expect((await write(undefined, "Whatever is there")).updatedAt).toBeGreaterThan(second.updatedAt);
      await noor(lessons.remove, { key: KEY });
    }
  } finally {
    Date.now = clock;
  }
});

test("characters nobody sees are taken out, and emoji and scripts that need joiners stay whole", async () => {
  const { noor } = world();
  const hidden = "\u200b\u202e\u2066\ufeff\u00ad\u{e0041}\ue000\u{f0000}\u0378\u0007";
  const seen = "👩\u200d💻 می\u200cخواهم ❤️";
  await noor(lessons.save, { key: KEY, title: `A${hidden}b ${seen}`, description: `C${hidden.slice(0, -1)}d`, body: `1. E${hidden}f ${seen}\r\n\n\tTab\r2. G` });
  expect(await noor(lessons.get, { key: KEY })).toMatchObject({ title: `A b ${seen}`, description: "Cd", body: `1. Ef ${seen}\n\n\tTab\n2. G` });
  await expect(noor(lessons.save, { key: KEY, ...LESSON, title: "\u200b\u2060" })).rejects.toThrow("The title is empty");
  await expect(noor(lessons.save, { key: KEY, ...LESSON, body: "# \u200b" })).rejects.toThrow("at least one step");
});

test("a lesson has from one to 30 steps", async () => {
  const { b, noor } = world();
  const steps = (n) => Array.from({ length: n }, (_, i) => `${i + 1}. Step`).join("\n");
  for (const fn of [lessons.save, links.share]) {
    for (const body of ["# Only a heading", "---", "```\n```"]) await expect(noor(fn, { key: KEY, ...LESSON, body })).rejects.toThrow("A lesson has at least one step.");
    await expect(noor(fn, { key: KEY, ...LESSON, body: steps(31) })).rejects.toThrow("A lesson has at most 30 steps. This one has 31.");
  }
  expect(b.tables.lessons ?? []).toEqual([]);
  await noor(lessons.save, { key: KEY, ...LESSON, body: steps(30) });
});

test("a person has 200 at most, and may still change one of them", async () => {
  const { noor, sam } = world();
  for (let i = 0; i < 200; i++) await noor(lessons.save, { key: `lesson-${i}`, ...LESSON });
  for (const fn of [lessons.save, links.share]) await expect(noor(fn, { key: KEY, ...LESSON })).rejects.toThrow("200 lessons");
  await noor(links.share, { key: "lesson-7", ...LESSON, title: "Newer" });
  await sam(lessons.save, { key: KEY, ...LESSON });
  await noor(lessons.remove, { key: "lesson-7" });
  await noor(lessons.save, { key: KEY, ...LESSON });
});

test("deleting an account takes its lessons and links with it, however many", async () => {
  const { b, noor, sam, read } = world();
  let token;
  for (let i = 0; i < 120; i++) ({ token } = await noor(links.share, { key: `lesson-${i}`, ...LESSON }));
  await sam(lessons.save, { key: KEY, ...LESSON });
  await noor(deleteMine);
  expect(await read(token)).toBeNull(); // before the rest is gone, too
  await b.drain(["lessons/lessons:dropRest"]);
  expect(b.tables.lessons.map(({ key }) => key)).toEqual([KEY]);
});

test("the address for the Mac app answers the lesson, or that it is gone", async () => {
  const token = "t".repeat(43);
  let value = { ...LESSON }, asked = [];
  globalThis.fetch = async (_url, init) => {
    asked.push(JSON.parse(init.body));
    if (value === undefined) throw new Error("no connection");
    return Response.json({ status: "success", logLines: [], value });
  };
  const get = async (of) => {
    const response = await GET(new Request("https://mates.example"), { params: Promise.resolve({ token: of }) });
    expect(response.headers.get("cache-control")).toBe("no-store");
    return [response.status, await response.json()];
  };
  expect(await get(token)).toEqual([200, LESSON]);
  expect(asked).toMatchObject([{ path: "lessons/shared:read", args: [{ secret: SECRET, token }] }]);
  value = null;
  expect(await get(token)).toEqual([404, { error: "gone" }]);
  value = undefined;
  expect(await get(token)).toEqual([503, { error: "unavailable" }]);
  // What is no token is not even asked for.
  asked = [];
  expect(await get("x")).toEqual([404, { error: "gone" }]);
  expect(asked).toEqual([]);
});

test("the button opens the Mac app with the page's whole address", () => {
  expect(openInMates("https://mates.example/lesson/abc")).toBe("ai.casuro.app://lesson?link=https%3A%2F%2Fmates.example%2Flesson%2Fabc");
  expect(startInMates("abc-123")).toBe("ai.casuro.app://lesson?key=abc-123");
});

test("the page lists the steps the Mac app teaches", () => {
  for (const body of [
    "About it.\n\n1. Open **Notes**\n\n   It is in front.\n2) Press `Return`\n\nThat is all.",
    "# One\n\nwords\n\n# Two\n\n```\n# not a step\n```\n## Under it",
    "# Title\n\n## First\n- a\n\n## Second",
    "Before\n\n- [ ] Tick [this](https://example.com)\n- and _that_\n  - not this",
    "# Head\n\nFirst part\nmore of it\n\nSecond <b>part</b>\r\n\r\nThird",
    `1. ${"long ".repeat(100)}\n2. <script>alert(1)</script>\n3. ![x](javascript:alert(1))`,
    "```\n1. code\n```\n\n---\n\nWords",
    "", "***", "1. \n2. b",
    `1. ${" ".repeat(4100)}far\n2. b`, `1. [](${"a".repeat(4100)})\n2. b`, `1. ${"*".repeat(4100)}x\n2. b`, // longer than any step
    "0. a\n 1. b\n  2. not\n10) c\n1.no", "~~~\n1. code\n```\n2. out?\n~~~\n3. end", "# One\n\n- a\n* b\n+ c", "#### a\n#### b\n# c", "1. ---\n2. ***\n3. ```", "> 1. quoted\n> 2. quoted", "1. [](x)\n2. ![](y)\n3. &nbsp;", "1. Salt &amp; pepper\n2. &lt;Enter&gt; &quot;a&quot; it&#39;s\n3. &amp;lt; &amp;amp; &copy; &#38;\n4. `&lt;b&gt;` \\&lt; &lt;https://x.y&gt;\n5. &amp;", "\u00a01. a\n1.\u00a0b", "a\n \t\nb\r\n\r\nc\rd",
  ]) expect(lessonSteps(body)).toEqual(stepsOf(body).steps.map((step) => step.do));
  expect(lessonSteps("1. Salt &amp; pepper\n2. &lt;Enter&gt; &quot;a&quot; it&#39;s\n3. &amp;lt;")).toEqual(["Salt & pepper", '<Enter> "a" it\'s', "&lt;"]); // once
});

test("a text made to be slow to read is not", () => {
  // Far above the fraction of a second it takes, as a busy machine is slow: what does not end well takes minutes.
  for (const part of ["![", "**a", "_a ", "[", "`", "<http:", " *a"]) {
    const started = performance.now();
    lessonSteps(`1. ${part.repeat(20_000 / part.length)}`);
    expect([part, performance.now() - started < 3000]).toEqual([part, true]);
  }
});

test("the document editor gets only what it can give back", () => {
  for (const body of [
    "", "1. Open **Notes**\n\n   It is in front.\n2. Press `Return`", "About *it*.\n\n1) a\n2) b\n\n- c\n- d", "1. a  \n   b\n2. Press \\* & 1 < 2 > 0", "# A\n\ntext [l](http://x.y 'ti') <http://y.z>\n\n> quote\n\n---\n\n```js\nx<1 &amp;\n```",
    "snake_case_x 2*3*4 ~~no~~",
  ]) expect([body, keepsAll(body)]).toEqual([body, true]);
  for (const body of [
    "1. a\n\n| a | b |\n|---|---|\n| 1 | 2 |", "1. ![i](http://x/y.png) z", "- [ ] t\n- [x] u", "1. <b>x</b> y", "<!-- for Wingmate -->\n\n1. a", "1. Press <Enter> now", "<div>\n\n1. a\n\n</div>", "1. [r][1]\n\n[1]: http://q.z", "1. a[^1]\n\n[^1]: foot", "1. &copy; me", "A\n===\n\nb", // whose first step the Mac app would no longer find
  ]) expect([body, keepsAll(body)]).toEqual([body, false]);
});

test("signs that need no escaping are kept as they were typed", () => {
  expect(tidy("1. Salt &amp; pepper, 1 &lt; 2 &gt; 0\n2. Press &lt;Enter&gt; &amp;copy; `&amp;`\n&gt; no quote")).toBe("1. Salt & pepper, 1 < 2 > 0\n2. Press &lt;Enter> &amp;copy; `&amp;`\n&gt; no quote");
});

test("the page shows the newest, and words that were not saved stay", () => {
  const at = (updatedAt, title = "Make a list") => ({ ...LESSON, title, updatedAt });
  const writing = begun(at(5));
  expect(newest(writing, at(5))).toBe(writing);
  expect(newest(writing, at(4, "Older"))).toBe(writing);
  expect(newest(writing, at(6, "Newer"))).toMatchObject({ now: { title: "Newer" }, base: 6 });
  const mine = { ...writing, now: { ...writing.now, title: "Mine" } };
  expect(newest(mine, at(6, "Newer"))).toBe(mine);
  // Written on while it was saved: still to be saved, over what was just saved.
  const on = saved({ ...mine, now: { ...mine.now, title: "Mine too" } }, mine.now, 7);
  expect([isChanged(on), on.base, on.now.title]).toEqual([true, 7, "Mine too"]);
});

test("words written over a lesson that changed elsewhere become a second lesson", async () => {
  const { b, noor, read } = world();
  const save = (lesson) => noor(lessons.save, lesson), share = (lesson) => noor(links.share, lesson);
  const { token, updatedAt: base } = await share({ key: KEY, ...LESSON });
  await save({ key: KEY, ...LESSON, body: "1. From the Mac" });
  const text = { ...LESSON, body: "1. From the web" };
  for (const write of [save, share]) {
    const made = await writeOrCopy({ key: KEY, base, first: LESSON, text, write, save });
    expect([made.key === KEY, made.done]).toEqual([false, null]);
    expect(await noor(lessons.get, { key: made.key })).toEqual({ key: made.key, ...text, token: null, updatedAt: made.updatedAt });
  }
  expect((await read(token)).body).toBe("1. From the Mac");
  expect(b.tables.lessons).toHaveLength(3);
  // Deleted elsewhere: the same. Without words of one's own: no second lesson.
  await noor(lessons.remove, { key: KEY });
  expect((await writeOrCopy({ key: KEY, base, first: LESSON, text, write: save, save })).key).not.toBe(KEY);
  await expect(writeOrCopy({ key: KEY, base, first: LESSON, text: LESSON, write: share, save })).rejects.toThrow();
  expect(b.tables.lessons).toHaveLength(3);
  // Any other refusal is said, and writes nothing.
  await expect(writeOrCopy({ key: KEY, base: null, first: LESSON, text: { ...LESSON, title: "" }, write: save, save })).rejects.toThrow("title is empty");
  expect(b.tables.lessons).toHaveLength(3);
});

test("a save gives the page its address without beginning it anew, and a link after that does", () => {
  const fresh = { key: null, path: "/library/lessons/new", turn: 0 };
  const moved = { ...fresh, key: "abc" }; // saved, and the address not there yet
  expect(follow(moved, fresh.path)).toBe(moved);
  const there = follow(moved, "/library/lessons/abc");
  expect(there).toEqual({ key: "abc", path: "/library/lessons/abc", turn: 0 });
  expect(follow(there, "/library/lessons/new")).toEqual({ key: null, path: "/library/lessons/new", turn: 1 });
  expect(follow(there, "/library/lessons/def")).toEqual({ key: "def", path: "/library/lessons/def", turn: 1 });
  expect(follow(there, "/library")).toBe(there);
});
