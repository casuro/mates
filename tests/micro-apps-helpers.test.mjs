import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  MAX_AT_ONCE,
  MAX_PER_REPLY,
  PAGE_BUILDER,
  claimFiles,
  commandProblem,
  guardProject,
  helpersBusy,
  helpersOn,
  pageBuilderPrompt,
  projectSection,
  readBriefing,
  resetClaims,
  taskWatcher,
} from "../apps/agents/flue/src/app-helpers.ts";
import { createCorrelator } from "../apps/agents/flue/src/correlate.ts";
import { spendBlocked } from "../apps/web/convex/microApps/builder.ts";
import * as credits from "../apps/web/convex/billing/credits.ts";
import * as flag from "../apps/web/convex/microApps/flag.ts";

// The builder's page builders:
// which files each may write, what its shell may do, its
// limits, and what the builder gets back when one does not finish.

const SESSION = "session_1";
const mayPay = async () => null;
const brief = (title, ...files) => `${title}\nFILES:\n${files.map((f) => `- ${f}`).join("\n")}\n\nBuild it with listOrders().`;

/** A project whose changes and commands are written down. */
function project() {
  const log = [];
  const note = (name) => async (path) => void log.push(`${name} ${path}`);
  const cwd = "/home/user/app";
  const sandbox = {
    cwd,
    resolvePath: (p) => (p.startsWith("/") ? p : `${cwd}/${p}`),
    writeFile: note("write"),
    mkdir: note("mkdir"),
    rm: note("rm"),
    exec: async (command) => (log.push(`exec ${command}`), { stdout: "", stderr: "", exitCode: 0 }),
    readFile: async () => "text",
  };
  return { log, guarded: guardProject(sandbox, SESSION) };
}

let next = 0;
/** Starts one task as Flue does: rendered, announced, then run. */
function run(prompt, work, { limits, pay = mayPay, agent = PAGE_BUILDER } = {}) {
  const watcher = taskWatcher(limits);
  if (agent === PAGE_BUILDER) claimFiles(SESSION, prompt, pay);
  const taskId = `task_${++next}`;
  watcher.observe({ type: "task_start", taskId, agent, prompt, instanceId: SESSION }, {});
  const tool = (act) => watcher.interceptor({ type: "tool", toolCallId: "c", toolName: "write" }, { taskId }, act);
  return { taskId, tool, done: watcher.interceptor({ type: "task", taskId }, { instanceId: SESSION }, () => work(tool)) };
}
const gate = () => {
  let open;
  const promise = new Promise((resolve) => (open = resolve));
  return { promise, open };
};

afterEach(() => resetClaims(SESSION));

test("off unless the server says on", () => {
  expect(helpersOn({})).toBe(false);
  expect(helpersOn({ APP_BUILDER_HELPERS: "true" })).toBe(false);
  expect(helpersOn({ APP_BUILDER_HELPERS: "on" })).toBe(true);
});

describe("a briefing", () => {
  test("names its files, folders and dynamic routes included", () => {
    const prompt = "Orders page\nFILES:\n- src/app/orders\n- `src/app/orders2/[id]/page.tsx` (new)\n- /home/user/app/src/app/docs/[...slug]\n\nThen:\n- src/db/schema.ts has the table";
    expect(readBriefing(prompt)).toEqual({ title: "Orders page", files: ["src/app/orders/", "src/app/orders2/[id]/page.tsx", "src/app/docs/[...slug]/"] });
    expect(pageBuilderPrompt(readBriefing(prompt))).toContain("- src/app/orders/");
  });

  for (const line of ["FILES", "**Files:**", "## Files", "- FILES:", "Files you may write:", "**FILES (only these):**"]) {
    test(`may head its files with ${line}`, () =>
      expect(readBriefing(`Orders page\n${line}\n- src/app/orders/\n\nBuild it`)).toEqual({ title: "Orders page", files: ["src/app/orders/"] }));
  }

  test("may be for a page about files", () => {
    expect(readBriefing("Files page\nFILES:\n- src/app/files/")).toEqual({ title: "Files page", files: ["src/app/files/"] });
  });

  for (const file of [
    "src/app/",
    "src/components",
    "src/app/layout.tsx",
    "src/app/globals.css",
    "src/app/%5Fcasuro/x.tsx",
    "src/components/ui/button.tsx",
    "src/db/schema.ts",
    "src/app/../db/schema.ts",
    "../../etc/passwd",
    "/etc/passwd",
    "package.json",
    "casuro.json",
    "drizzle/",
    ".env.local",
    "src/lib/x.ts",
    "src/proxy.ts",
  ]) {
    test(`may not name ${file}`, () => expect(() => readBriefing(brief("P", file))).toThrow("not a page builder's to write"));
  }

  test("is refused without files, or with too many", () => {
    expect(() => readBriefing("Build the orders page")).toThrow("FILES:");
    expect(() => readBriefing("P\nFILES:\n\nBuild it")).toThrow("names no files");
    expect(() => readBriefing(brief("P", ...Array.from({ length: 13 }, (_, i) => `src/app/p${i}/`)))).toThrow("the most is 12");
  });
});

describe("claims", () => {
  test("never overlap while their page builders work", () => {
    claimFiles(SESSION, brief("Orders", "src/app/orders/"), mayPay);
    expect(() => claimFiles(SESSION, brief("Order", "src/app/orders/[id]/page.tsx"), mayPay)).toThrow('already belongs to "Orders"');
    expect(() => claimFiles("another", brief("Order", "src/app/orders/"), mayPay)).not.toThrow();
    resetClaims("another");
  });

  test(`stop at ${MAX_AT_ONCE} at once and ${MAX_PER_REPLY} a request`, async () => {
    for (let i = 0; i < MAX_AT_ONCE; i++) claimFiles(SESSION, brief(`P${i}`, `src/app/p${i}/`), mayPay);
    expect(() => claimFiles(SESSION, brief("One more", "src/app/more/"), mayPay)).toThrow("most at once");
    resetClaims(SESSION);
    for (let i = 0; i < MAX_PER_REPLY; i++) await run(brief(`P${i}`, `src/app/p${i}/`), async () => "ok").done;
    expect(() => claimFiles(SESSION, brief("One more", "src/app/more/"), mayPay)).toThrow("Do this piece yourself");
  });

  test("the same briefing again is the same task, not a clash", () => {
    const prompt = brief("Orders", "src/app/orders/");
    claimFiles(SESSION, prompt, mayPay);
    expect(() => claimFiles(SESSION, prompt, mayPay)).not.toThrow();
  });
});

describe("the project", () => {
  test("lets each write its own files, at the same time, and nothing else", async () => {
    const { log, guarded } = project();
    const ready = gate();
    const piece = (name, other) =>
      run(brief(name, `src/app/${name}/`), async (tool) => {
        await ready.promise;
        await tool(() => guarded.mkdir(`src/app/${name}`));
        await tool(() => guarded.writeFile(`/home/user/app/src/app/${name}/page.tsx`, "x"));
        for (const file of [`src/app/${other}/page.tsx`, "src/db/schema.ts", "package.json", `src/app/${name}/../layout.tsx`]) {
          await expect(tool(() => guarded.writeFile(file, "x"))).rejects.toThrow("not one of your files");
        }
        await expect(tool(() => guarded.rm("src/db"))).rejects.toThrow("not one of your files");
        await expect(tool(() => guarded.exec("git commit -am x"))).rejects.toThrow("only reads");
        await tool(() => guarded.exec("ls src"));
        return name;
      });
    const both = [piece("orders", "stock"), piece("stock", "orders")];
    ready.open();
    expect(await Promise.all(both.map((p) => p.done))).toEqual(["orders", "stock"]);
    expect(log.filter((l) => l.startsWith("write")).sort()).toEqual(["orders", "stock"].map((n) => `write /home/user/app/src/app/${n}/page.tsx`));
    expect(log.some((l) => l.includes("git"))).toBe(false);
  });

  test("keeps the builder off files being written, and its commit waiting, until the answer", async () => {
    const { guarded } = project();
    const { promise, open } = gate();
    const orders = run(brief("Orders", "src/app/orders/"), () => promise);
    await expect(guarded.writeFile("src/app/orders/page.tsx", "x")).rejects.toThrow('belongs to "Orders"');
    await expect(guarded.rm("src/app")).rejects.toThrow('belongs to "Orders"');
    await guarded.writeFile("src/db/schema.ts", "x");
    await guarded.exec("bun add zod");
    expect(helpersBusy(SESSION)).toContain('"Orders"');
    open("done");
    await orders.done;
    expect(helpersBusy(SESSION)).toBeNull();
    await guarded.writeFile("src/app/orders/page.tsx", "x");
  });

  test("refuses a page builder that is over, and one no claim explains after a restart", async () => {
    const { guarded, log } = project();
    const orders = run(brief("Orders", "src/app/orders/"), async () => "ok");
    await orders.done;
    await expect(orders.tool(() => guarded.writeFile("src/app/orders/page.tsx", "x"))).rejects.toThrow("is over");
    claimFiles(SESSION, brief("Stock", "src/app/stock/"), mayPay);
    const unknown = (act) => taskWatcher().interceptor({ type: "tool", toolCallId: "c", toolName: "write" }, { taskId: "task_before_restart" }, act);
    await expect(unknown(() => guarded.exec("rm -rf src"))).rejects.toThrow("is over");
    expect(log).toEqual([]);
  });

  test("leaves the builder's other sub-agents as they were", async () => {
    const { guarded, log } = project();
    await run("Tidy the copy", async (tool) => tool(() => guarded.exec("bun run check")), { agent: "copywriter" }).done;
    expect(log).toEqual(["exec bun run check"]);
  });
});

describe("a page builder's shell", () => {
  for (const command of [
    "ls -la src",
    "cat src/db/schema.ts | head -40",
    "cd /home/user/app && cat src/app/page.tsx",
    "find 'src' -type f -name '*.tsx' 2>/dev/null | head -1000",
    "rg --version",
    "rg --line-number --with-filename --color never --glob '*.ts' -- 'a|b;c' 'src'",
    "grep -rnH -E --include='*.ts' -- 'it'\\''s' '.'",
    "bun scripts/visit.mjs /orders --as member",
    "bunx eslint src/app/orders/page.tsx",
  ]) test(`runs ${command}`, () => expect(commandProblem(command)).toBeNull());

  for (const command of [
    "git commit -am x",
    "bun add zod",
    "bun run db:migrate",
    "npm install zod",
    "echo x > src/db/schema.ts",
    "cat a >> b",
    "ls; rm -rf src",
    "ls && rm -rf src",
    "ls & rm x",
    "ls || rm x",
    "ls\nrm x",
    "cat $(rm x)",
    'cat "$(rm x)"',
    "cat `rm x`",
    "cat x | tee y",
    "cat x | sh",
    "find . -delete",
    "find . -exec rm {} +",
    "find . -fprintf out x",
    "rg --pre ./x.sh a",
    "tail -f log",
    "sed -i s/a/b/ x",
    "bun scripts/visit.mjs /api/x --method POST",
    "bun scripts/other.mjs",
    "bunx eslint --fix src",
    "bunx shadcn add x",
    "PATH=. ls",
    "cat 'x",
    "",
  ]) test(`refuses ${JSON.stringify(command)}`, () => expect(commandProblem(command)).toContain("only reads"));
});

describe("one that does not finish", () => {
  const prompt = brief("Orders", "src/app/orders/");

  test("gives its files back when its time is up", async () => {
    const orders = run(prompt, () => new Promise(() => {}), { limits: { timeMs: 20 } });
    await expect(orders.done).rejects.toThrow(/ran out of time.*src\/app\/orders\/.*finish the piece yourself/);
    expect(helpersBusy(SESSION)).toBeNull();
  });

  test("gives them back when it fails, without stopping the others", async () => {
    const orders = run(prompt, async () => { throw new Error("429 from the provider"); });
    const stock = run(brief("Stock", "src/app/stock/"), async () => "ok");
    await expect(orders.done).rejects.toThrow(/429.*finish the piece yourself/);
    expect(await stock.done).toBe("ok");
  });

  test("ends with the reply when the person presses Stop", async () => {
    const stop = new DOMException("Stopped", "AbortError");
    await expect(run(prompt, async () => { throw stop; }).done).rejects.toBe(stop);
    expect(helpersBusy(SESSION)).toBeNull();
  });

  test("never starts without credits, or when they cannot be checked", async () => {
    let worked = false;
    const work = async () => void (worked = true);
    await expect(run(prompt, work, { pay: async () => "Out of credits" }).done).rejects.toThrow("Out of credits");
    await expect(run(prompt, work, { pay: async () => { throw new Error("offline"); } }).done).rejects.toThrow("could not be checked");
    expect(worked).toBe(false);
  });

  test("stops when the credits run out halfway, but not for one failed check", async () => {
    let asked = 0;
    const pay = async () => {
      asked++;
      if (asked === 2) throw new Error("offline");
      return asked > 3 ? "Out of credits" : null;
    };
    await expect(run(prompt, () => new Promise(() => {}), { limits: { checkMs: 5 }, pay }).done).rejects.toThrow("Out of credits");
    expect(asked).toBe(4);
  });
});

describe("who pays", () => {
  test("a page builder's model calls resolve to the app's own session", () => {
    const { resolveInstance } = createCorrelator();
    resolveInstance({ type: "tool_start", instanceId: SESSION, conversationId: "lead", turnId: "t" });
    for (const id of ["a", "b"]) resolveInstance({ type: "task_start", taskId: id, turnId: "t", conversationId: `child_${id}` });
    for (const id of ["b", "a"]) expect(resolveInstance({ type: "turn", conversationId: `child_${id}`, turnId: `turn_${id}` })).toBe(SESSION);
  });

  test("the credits asked about are those of the person the session is for", async () => {
    process.env.FLUE_AGENT_SECRET = "glue";
    const spies = [
      spyOn(flag, "microAppsEnabled").mockReturnValue(true),
      spyOn(credits, "spendBlockedReason").mockImplementation(async (_ctx, org, user) => `${org}/${user}`),
    ];
    const rows = { s: { appId: "app", createdBy: "person" }, app: { organizationId: "org", status: "draft" } };
    const ctx = { db: { get: async (id) => rows[id] ?? null } };
    const ask = (secret) => (spendBlocked._handler ?? spendBlocked)(ctx, { secret, sessionId: "s" });
    try {
      expect(await ask("glue")).toBe("org/person");
      await expect(ask("wrong")).rejects.toThrow();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

test("the prompt carries the project's files and schema, or nothing when it could not be read", () => {
  const section = projectSection("src/app/page.tsx\n@@schema\nexport const orders = 1;\n");
  expect(section).toContain("src/app/page.tsx");
  expect(section).toContain("export const orders = 1;");
  expect(projectSection("")).toBe("");
});
