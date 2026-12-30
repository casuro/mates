import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIRST_PAGE_SCRIPT, STARTER_WORDS, firstPageLines, stopFirstPageWatch, watchFirstPage } from "../apps/agents/flue/src/sandboxes/app-first-page.ts";
import { BUILDING_FRAME, canPublish, previewStage } from "../apps/web/src/components/apps/logic.ts";
import { previewScript } from "../apps/web/micro-apps/gateway/src/preview.ts";

// The preview shown during an app's first build, from the moment its own
// first page works (apps/agents/flue/src/sandboxes/app-first-page.ts). What
// Casuro keeps of it (builder.setFirstPage) is in micro-apps-platform.test.mjs.

const at = (path) => join(import.meta.dir, "..", path);

describe("what the window shows", () => {
  test("the app being built, until its first page works", () => {
    expect(previewStage(null, "ready")).toBe("building");
    expect(previewStage({}, "ready")).toBe("building");
    expect(previewStage({ firstPageAt: 5 }, "ready")).toBe("ready");
  });

  test("before a saved version a sleeping or failed preview is still the building", () => {
    expect(previewStage({ firstPageAt: 5 }, "waking")).toBe("building");
    expect(previewStage({ firstPageAt: 5 }, "failed")).toBe("building");
  });

  test("with a saved version, the preview and how it is coming up", () => {
    for (const wake of ["waking", "ready", "failed"]) expect(previewStage({ headCommit: "a" }, wake)).toBe(wake);
  });

  test("a working first page is nothing to publish", () => {
    expect(canPublish({ firstPageAt: 5 })).toBe(false);
  });
});

describe("the watch in the sandbox", () => {
  test("is a script Node can read", () => {
    expect(() => new Bun.Transpiler({ loader: "js" }).transformSync(FIRST_PAGE_SCRIPT)).not.toThrow();
  });

  test("knows the starter's page by words that page still has", () => {
    const page = readFileSync(at("apps/agents/flue/template-app/src/app/page.tsx"), "utf8");
    for (const words of STARTER_WORDS) expect(page).toContain(words);
  });

  test("its lines are read whole, however they arrive, and nothing else is", () => {
    const heard = [];
    const read = firstPageLines((works) => heard.push(works));
    read("first-pa");
    read("ge yes\nsomething else\nfirst-page no\nfirst-page y");
    expect(heard).toEqual([true, false]);
    read("es\n");
    expect(heard).toEqual([true, false, true]);
  });
});

describe("the host's side of the watch", () => {
  // A sandbox whose command is held open until it is ended or killed.
  const sandbox = (id, { browser = true } = {}) => {
    const box = { sandboxId: id, runs: 0, killed: 0, say: null, end: null };
    box.files = { exists: async () => browser, write: async () => undefined };
    box.commands = {
      run: async (command, { onStdout } = {}) => {
        if (!onStdout) {
          if (command.includes("kill ")) box.killed++, box.end(1);
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        box.runs++;
        box.say = onStdout;
        const over = new Promise((resolve, reject) => {
          box.end = (exitCode) => (exitCode === 0 ? resolve({ exitCode }) : reject(new Error("the sandbox is gone")));
        });
        over.catch(() => undefined);
        return await over;
      },
    };
    return box;
  };
  const until = async (what) => {
    for (let i = 0; i < 3_000 && !what(); i++) await new Promise((r) => setTimeout(r, 2));
    expect(what()).toBeTruthy();
  };

  test("tells Mates each change, follows a replaced sandbox, and ends when stopped", async () => {
    const told = [];
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const { path, args } = await request.json();
        told.push([path, args[0].sandboxId, args[0].works]);
        return Response.json({ status: "success", value: null, logLines: [] });
      },
    });
    const before = { url: process.env.CONVEX_URL, secret: process.env.FLUE_AGENT_SECRET };
    process.env.CONVEX_URL = `http://127.0.0.1:${server.port}`;
    process.env.FLUE_AGENT_SECRET = "s";
    try {
      const first = sandbox("one");
      const second = sandbox("two");
      let live = first;
      watchFirstPage("session", () => live, 10);
      watchFirstPage("session", () => live, 10);
      await until(() => first.say);
      first.say("first-page no\nfirst-page yes\n");
      await until(() => told.length === 2);
      live = second;
      first.end(1);
      await until(() => second.say);
      second.say("first-page no\n");
      await until(() => told.length === 3);
      stopFirstPageWatch("session");
      second.say("first-page yes\n");
      await new Promise((r) => setTimeout(r, 50));
      expect(told).toEqual([
        ["microApps/builder:setFirstPage", "one", false],
        ["microApps/builder:setFirstPage", "one", true],
        ["microApps/builder:setFirstPage", "two", false],
      ]);
      expect([first.runs, second.runs, second.killed]).toEqual([1, 1, 1]);
    } finally {
      stopFirstPageWatch("session");
      server.stop(true);
      for (const [name, value] of [["CONVEX_URL", before.url], ["FLUE_AGENT_SECRET", before.secret]]) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }, 15_000);

  test("a sandbox image without a browser is left alone", async () => {
    const old = sandbox("old", { browser: false });
    watchFirstPage("old-image", () => old);
    await new Promise((r) => setTimeout(r, 30));
    expect(old.runs).toBe(0);
  });
});

test("the gateway knows a frame opened while the builder works by the name the page gives it", () => {
  expect(previewScript("https://mates.example")).toContain(`window.name==="${BUILDING_FRAME}"`);
});

test("the preview hides the error box while the builder works, and shows what is left after", () => {
  const drawn = new Set();
  let look;
  const window = { parent: { postMessage() {} }, name: BUILDING_FRAME };
  const document = {
    createElement: () => ({ get isConnected() { return drawn.has(this); }, remove() { drawn.delete(this); } }),
    head: { append: (style) => drawn.add(style) },
  };
  const script = previewScript("https://mates.example").replace(/^<script[^>]*>|<\/script>$/g, "");
  new Function("window", "parent", "document", "location", "addEventListener", "setInterval", script)(
    window, window.parent, document, { pathname: "/", search: "" }, () => {}, (fn) => (look = fn),
  );
  expect(drawn.size).toBe(1);
  window.name = "";
  look();
  expect(drawn.size).toBe(0);
  window.name = BUILDING_FRAME;
  look();
  expect(drawn.size).toBe(1);
});
