import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DESIGN_REVIEW_MARKER,
  LOOK_SCRIPT,
  isDesignReview,
  lookNotes,
  lookPath,
  lookVisitor,
  turnAsk,
} from "../apps/agents/flue/src/sandboxes/app-look.ts";
import { COVER_SCRIPT } from "../apps/agents/flue/src/sandboxes/app-cover.ts";

// The builder's look at its own preview (apps/agents/flue/src/sandboxes/
// app-look.ts): which pages it may ask for, what it is told beside the
// pictures, and how a turn that answers a look is told from one its owner
// started.

const report = (over = {}) => ({
  status: 200,
  files: ["/x/look-laptop-1.jpg", "/x/look-laptop-2.jpg", "/x/look-phone.jpg"],
  pageHeight: 1600,
  screens: 2,
  sideways: false,
  errors: [],
  ...over,
});

describe("which page a look may open", () => {
  test("a path of the app, with a query", () => {
    expect(lookPath(undefined)).toBe("/");
    expect(lookPath("  ")).toBe("/");
    expect(lookPath("/admin")).toBe("/admin");
    expect(lookPath("/people/42?tab=notes&sort=new")).toBe("/people/42?tab=notes&sort=new");
  });

  test("never another site, and nothing a shell would read", () => {
    expect(lookPath("https://example.com/")).toBeNull();
    expect(lookPath("//example.com")).toBeNull();
    expect(lookPath("admin")).toBeNull();
    expect(lookPath("/a'; rm -rf / #")).toBeNull();
    expect(lookPath("/a b")).toBeNull();
    expect(lookPath("/$(whoami)")).toBeNull();
    expect(lookPath("/`id`")).toBeNull();
    expect(lookPath(`/${"a".repeat(400)}`)).toBeNull();
  });
});

describe("what the builder is told beside the pictures", () => {
  test("what the pictures are", () => {
    const notes = lookNotes("/", "admin", report());
    expect(notes).toContain("/ as an admin: 2 laptop pictures");
    expect(notes).toContain("then the phone");
    expect(notes).not.toContain("sideways");
    expect(notes).not.toContain("errors");
  });

  test("what is cut off at the phone's right edge is named", () => {
    const notes = lookNotes("/review", "admin", report({ cutOff: ["APPROVED", "Reject"] }));
    expect(notes).toContain('past the right edge of the screen: "APPROVED", "Reject". They are cut off. Fix it.');
    // When the whole page scrolls sideways, what causes it is still named.
    const wide = lookNotes("/", "admin", report({ sideways: true, cutOff: ["APPROVED"] }));
    expect(wide).toContain("scrolls sideways");
    expect(wide).toContain('"APPROVED"');
  });

  test("a long page says how much of it was photographed", () => {
    expect(lookNotes("/", "member", report({ screens: 6 }))).toContain("6 laptop screens long; the pictures show the first 2");
  });

  test("what a picture cannot show: sideways scrolling, errors, an error page", () => {
    const notes = lookNotes("/admin", "member", report({ sideways: true, errors: ["Hydration failed"], status: 500 }));
    expect(notes).toContain("as a member");
    expect(notes).toContain("scrolls sideways");
    expect(notes).toContain("- Hydration failed");
    expect(notes).toContain("answered 500");
  });
});

describe("a turn that answers a look", () => {
  test("is told from one the owner started", () => {
    expect(isDesignReview(`${DESIGN_REVIEW_MARKER} The pictures you asked for.`)).toBe(true);
    expect(isDesignReview(`  ${DESIGN_REVIEW_MARKER} x`)).toBe(true);
    expect(isDesignReview("Make the header blue")).toBe(false);
    expect(isDesignReview(`Please do a ${DESIGN_REVIEW_MARKER}`)).toBe(false);
  });

  test("its commit is named for what it did, not for the pictures", () => {
    expect(turnAsk("Make the header blue")).toBe("Make the header blue");
    expect(turnAsk(`${DESIGN_REVIEW_MARKER} The pictures you asked for.`)).not.toContain(DESIGN_REVIEW_MARKER);
  });

  test("the owner's chat hides it by the same opening", () => {
    const chat = readFileSync(join(import.meta.dir, "../apps/web/src/components/apps/app-builder-chat.tsx"), "utf8");
    expect(chat).toContain(`const DESIGN_REVIEW_MARKER = ${JSON.stringify(DESIGN_REVIEW_MARKER)};`);
  });
});

describe("the scripts", () => {
  test("a look is taken as the app's own person, in the role asked", () => {
    expect(JSON.parse(lookVisitor({ email: "ada@example.com", name: "Ada" }, "member"))).toEqual({
      id: "casuro-look",
      email: "ada@example.com",
      name: "Ada",
      role: "member",
    });
  });

  test("both scripts are valid JavaScript and sign the app's requests", () => {
    for (const script of [LOOK_SCRIPT, COVER_SCRIPT]) {
      expect(script).toContain("await signRequests(context)");
      expect(script).toContain("x-casuro-signature");
      // The page is opened by name: from 127.0.0.1 next dev refuses the
      // page's live-reload connection and the page never comes alive.
      expect(script).toContain('const origin = "http://localhost:3000";');
      expect(script).not.toContain("127.0.0.1");
      // A page that redirects ("/" to "/admin") is opened where it ends up.
      expect(script).toContain("page.goto(origin + (await finalPath(");
      // Parses as a module: a slip in the shared opening would break covers too.
      expect(() => new Bun.Transpiler({ loader: "js" }).transformSync(script)).not.toThrow();
    }
  });
});

// ---------------------------------------------------------------------------
// What the builder asks its owner (ask_owner), as the chat reads it, and
// the design notes every sandbox is given.

import { answerText, askQuestions, openAsk } from "../apps/web/src/components/apps/builder-questions-logic.ts";
import { DESIGN_DIR, designReferenceFiles } from "../apps/agents/flue/src/sandboxes/app-project.ts";

const user = (text) => ({ id: `u-${text}`, role: "user", parts: [{ type: "text", text }] });
const asks = (id, input) => ({
  id: `a-${id}`,
  role: "assistant",
  parts: [
    { type: "text", text: "Starting." },
    { type: "dynamic-tool", toolName: "ask_owner", toolCallId: id, state: "output-available", input, output: "Shown" },
    { type: "dynamic-tool", toolName: "write", toolCallId: `${id}-w`, state: "output-available", input: {}, output: "" },
  ],
});
const feel = {
  questions: [
    {
      question: "How should it feel?",
      options: [{ label: "Calm and editorial", hint: "serif, paper" }, { label: "Sharp and technical" }],
    },
    {
      question: "Which colours?",
      options: [
        { label: "Forest", colors: ["#1f6f5c", "#f4f1ea", "javascript:alert(1)"] },
        { label: "Ink", colors: ["#111827"] },
      ],
    },
  ],
};

describe("the builder's questions in the chat", () => {
  test("are read from the ask, and anything malformed is left out", () => {
    const questions = askQuestions(feel);
    expect(questions).toHaveLength(2);
    expect(questions[0].options[0]).toEqual({ label: "Calm and editorial", hint: "serif, paper" });
    // A colour is a hex colour or it is not shown.
    expect(questions[1].options[0].colors).toEqual(["#1f6f5c", "#f4f1ea"]);
    expect(askQuestions(null)).toEqual([]);
    expect(askQuestions({ questions: [{ question: "One option?", options: [{ label: "Only" }] }] })).toEqual([]);
    expect(askQuestions({ questions: "nope" })).toEqual([]);
  });

  test("stay open until the owner says something, and not after", () => {
    expect(openAsk([user("Build a tracker"), asks("call-1", feel)])).toMatchObject({ id: "call-1" });
    expect(openAsk([user("Build a tracker"), asks("call-1", feel), user("Calm, please")])).toBeNull();
    expect(openAsk([user("Build a tracker")])).toBeNull();
  });

  test("the builder's own pictures coming back do not count as an answer", () => {
    const review = user("[Design review] The pictures you asked for.");
    expect(openAsk([user("Build a tracker"), asks("call-1", feel), review])).toMatchObject({ id: "call-1" });
  });

  test("a later ask replaces an earlier one", () => {
    const messages = [user("Build"), asks("call-1", feel), user("Calm"), asks("call-2", feel)];
    expect(openAsk(messages)).toMatchObject({ id: "call-2" });
  });

  test("picks are sent as plain lines the builder can read", () => {
    const questions = askQuestions(feel);
    expect(answerText(questions, { 0: "Sharp and technical", 1: "Forest" })).toBe(
      "How should it feel? Sharp and technical\nWhich colours? Forest",
    );
    expect(answerText(questions, { 1: "Ink" })).toBe("Which colours? Ink");
  });
});

describe("the design notes a sandbox is given", () => {
  test("sit outside the app's project, with their licence", () => {
    const files = designReferenceFiles(join(import.meta.dir, "../apps/agents/flue/design-references"));
    const names = files.map((f) => f.path);
    for (const note of ["anti-ai-slop", "color", "typography", "craft-details", "motion", "copywriting", "icons"]) {
      expect(names).toContain(`${DESIGN_DIR}/${note}.md`);
    }
    expect(names).toContain(`${DESIGN_DIR}/LICENSE-refero`);
    expect(files.find((f) => f.path.endsWith("LICENSE-refero")).data).toContain("MIT License");
    expect(DESIGN_DIR.startsWith("/home/user/app")).toBe(false);
  });
});

describe("the builder working as a mate", () => {
  test("is told who it is after its own rules, which win", async () => {
    const source = readFileSync(join(import.meta.dir, "../apps/agents/flue/src/agents/micro-app-builder.ts"), "utf8");
    // Its place in the prompt: after the builder's rules, before the app.
    expect(source).toMatch(/buildPrompt\(shared\) \+\s+mateSection\(current\?\.mate\) \+\s+playbookSection\(current\?\.playbook\) \+\s+header \+/);
    expect(readFileSync(join(import.meta.dir, "../apps/agents/flue/src/prompts/builder.ts"), "utf8")).toContain("where the two disagree the rules above win");
  });
});

// A version's log as the page draws it (release-log.tsx).
import { logLines, logTime } from "../apps/web/src/components/apps/back/publish/release-log-lines.ts";

describe("a version's log on the page", () => {
  test("each kept line is a row with its time; steps and the failure are marked", () => {
    // Times are milliseconds since 1970, as the release job stamps them.
    const t = 1_795_000_000_000;
    const kept = `${t}\tVersion 3, from abc1234\n${t}\t\n${t}\t> install\n${t + 1000}\tadded 382 packages\n${t + 8000}\t\n${t + 8000}\tFailed: build failed\n`;
    expect(logLines(kept)).toEqual([
      { at: t, text: "Version 3, from abc1234", step: false, failed: false },
      { at: t, text: "install", step: true, failed: false },
      { at: t + 1000, text: "added 382 packages", step: false, failed: false },
      { at: t + 8000, text: "", step: false, failed: false },
      { at: t + 8000, text: "Failed: build failed", step: false, failed: true },
    ]);
  });

  test("a line kept without a time still shows, and a time reads as a log's does", () => {
    expect(logLines("plain old line\n")).toEqual([{ at: null, text: "plain old line", step: false, failed: false }]);
    expect(logTime(new Date(2026, 10, 21, 13, 9, 4).getTime())).toBe("2026-11-21 13:09:04");
  });
});

describe("a page that redirects", () => {
  // The browser would follow a redirect carrying the first request's
  // signature, made for another path, and the app would refuse it; so the
  // scripts follow the app's redirects first, signing each hop.
  const source = LOOK_SCRIPT.slice(LOOK_SCRIPT.indexOf("async function finalPath"), LOOK_SCRIPT.indexOf("// Only the app's own requests"));
  const make = (answers) => {
    const asked = [];
    const fetch = async (url, init) => {
      const path = url.slice("http://localhost:3000".length);
      asked.push({ path, signedFor: init.headers.path });
      const to = answers[path];
      return { status: to ? 307 : 200, headers: { get: () => to ?? null } };
    };
    const signed = (_method, pathname) => ({ path: pathname });
    const finalPath = new Function("fetch", "signed", "origin", `${source}; return finalPath;`)(fetch, signed, "http://localhost:3000");
    return { finalPath, asked };
  };

  test("is followed to where it ends up, each hop signed for its own path", async () => {
    const { finalPath, asked } = make({ "/": "/admin", "/admin": "/admin/jobs?tab=all" });
    expect(await finalPath("/")).toBe("/admin/jobs?tab=all");
    expect(asked).toEqual([
      { path: "/", signedFor: "/" },
      { path: "/admin", signedFor: "/admin" },
      { path: "/admin/jobs?tab=all", signedFor: "/admin/jobs" },
    ]);
  });

  test("never off the app, and not forever", async () => {
    expect(await make({ "/": "https://example.com/x" }).finalPath("/")).toBe("/");
    const loop = make({ "/a": "/b", "/b": "/a" });
    expect(["/a", "/b"]).toContain(await loop.finalPath("/a"));
    expect(loop.asked.length).toBe(5);
  });
});
