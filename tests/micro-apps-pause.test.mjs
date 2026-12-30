import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";

// An idle app's sandbox is paused and resumed (Preview wake): the builder host's real functions against a fake
// E2B that pauses, and a platform that answers what each test gives it.

process.env.E2B_APP_TEMPLATE = "casuro-app-test";
process.env.E2B_API_KEY = "e2b-test";
delete process.env.BOAT_API_KEY;
delete process.env.SANDBOX_PROVIDER;
const { Sandbox: E2B, CommandExitError: E2BExitError } = await import(Bun.resolveSync("e2b", `${import.meta.dir}/../apps/agents/flue/src`));
const { PROVIDERS, machines, rememberedId, CommandExitError } = await import("../apps/agents/flue/src/sandboxes/providers/index.ts");
const glue = await import("../apps/agents/flue/src/glue.ts");
const host = await import("../apps/agents/flue/src/agents/micro-app-builder.ts");
const { PAUSED_RETENTION_MS, appSandboxOptions, onceSetUp, prepareWorkspace, stepTimer } = await import(
  "../apps/agents/flue/src/sandboxes/app-project.ts"
);

const realFetch = globalThis.fetch;
let spies, boxes, events, platform, retention;
let sessions = 0;
let sessionId;

/** A sandbox as E2B keeps it: its state, and what was done to it in order. */
function box(id, { state = "running", files = {}, run = () => null } = {}) {
  const it = {
    state,
    files: new Map(Object.entries(files)),
    sandbox: {
      sandboxId: id,
      trafficAccessToken: `traffic-${id}`,
      getHost: (port) => `${port}-${id}.e2b.test`,
      isRunning: async () => it.state === "running",
      setTimeout: async () => {},
      updateNetwork: async (network) => {
        if (it.rulesFail) throw new Error("rules refused");
        events.push([id, "rules", Object.values(network.rules)[0]?.[0].transform.headers["x-key"] ?? "none"]);
      },
      commands: {
        run: async (command) => {
          events.push([id, "run", command]);
          const failed = run(command);
          if (failed) throw failed;
          return { exitCode: 0, stdout: command.includes("http_code") ? "200" : "", stderr: "" };
        },
      },
      files: {
        exists: async (path) => it.files.has(path),
        read: async (path) => {
          if (!it.files.has(path)) throw new Error("not found");
          return it.files.get(path);
        },
        write: async (path, data) => {
          for (const file of Array.isArray(path) ? path : [{ path, data }]) it.files.set(file.path, file.data);
          if (typeof path === "string") events.push([id, "write", path]);
        },
        remove: async (path) => void it.files.delete(path),
      },
    },
  };
  boxes.set(id, it);
  return it;
}
const APP = "/home/user/app";
const READY = { [`${APP}/.git/HEAD`]: "ref", [`${APP}/node_modules/.bin/next`]: "", [`${APP}/package.json`]: "{}" };
const bare = ({ sandboxId }) => sandboxId.split(":").at(-1);
const ran = (id) => events.filter(([at, what]) => at === id && what === "run").map(([, , command]) => command);

beforeEach(() => {
  sessionId = `pause-session-${++sessions}`;
  boxes = new Map();
  events = [];
  retention = [];
  platform = { key: "current", gone: false, down: false, bundle: null };
  const answer = async (fn, args) => {
    const name = getFunctionName(fn).split(":").pop();
    if (platform.down && name.startsWith("preview")) throw new Error("fetch failed");
    if (name === "forAgent") return { appId: "app", sessionId, headCommit: null, playbook: null };
    if (name === "previewEnv") return { CASURO_SPACE: "preview", KEY: platform.key };
    if (name === "previewNetwork") return [{ host: "api.test", headers: { "x-key": platform.key } }];
    if (name === "previewKeyPasses") return { KEY: `casuro-relay:${platform.key}` };
    if (name === "setPreview") platform.preview = args;
    if (name === "repoUrls") return { getUrl: platform.bundle, putUrl: "https://bucket.test/put" };
    return null;
  };
  spies = [
    spyOn(console, "log").mockImplementation(() => {}),
    spyOn(console, "warn").mockImplementation(() => {}),
    spyOn(glue, "glueSecret").mockReturnValue("server-secret"),
    spyOn(glue, "convexClient").mockReturnValue({ query: answer, mutation: answer, action: answer }),
    spyOn(E2B, "getInfo").mockImplementation(async (id) => {
      if (!boxes.has(id)) throw new Error("not found");
      return { state: boxes.get(id).state };
    }),
    spyOn(E2B, "connect").mockImplementation(async (id) => {
      const it = boxes.get(id);
      if (!it || it.cannotResume) throw new Error("not found");
      it.state = "running";
      events.push([id, "connect"]);
      return it.sandbox;
    }),
    spyOn(E2B, "create").mockImplementation(async () => box(`fresh-${boxes.size}`, { files: READY }).sandbox),
    spyOn(E2B, "kill").mockImplementation(async (id) => boxes.delete(id)),
  ];
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/paused-retention")) {
      retention.push([String(url).split("/").at(-2), JSON.parse(init.body)]);
      return new Response(null, { status: 204 });
    }
    return new Response(new Uint8Array([1]));
  };
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  globalThis.fetch = realFetch;
});

describe("an idle app's sandbox", () => {
  test("is paused when its time is up, woken only by an opening, and kept for a limited time", async () => {
    expect(appSandboxOptions(60_000)).toMatchObject({ kind: "app", timeoutMs: 60_000, pausedForMs: PAUSED_RETENTION_MS });
    await host.openBuilderSandbox(sessionId, null);
    expect(E2B.create.mock.calls[0][1]).toMatchObject({
      network: { allowPublicTraffic: false },
      lifecycle: { onTimeout: "pause", autoResume: false },
    });
    expect(retention).toEqual([["fresh-0", { pausedRetentionSeconds: PAUSED_RETENTION_MS / 1000 }]]);
  });

  test("is resumed as it was, with the platform's current rules and values before anything runs in it", async () => {
    const old = `${APP}/.env.local`;
    box("mine", { state: "paused", files: { ...READY, [old]: "KEY=old", [`${APP}/unsaved.ts`]: "work" } });
    platform.key = "rotated";
    const { sandbox, started } = await host.openBuilderSandbox(sessionId, "mine");
    expect(sandbox.sandboxId).toBe("mine");
    // The page's frame was cut off by the pause, so it is told to load again.
    expect(started).toBe(true);
    expect(events.filter(([id]) => id === "mine").slice(0, 3)).toEqual([
      ["mine", "connect"],
      ["mine", "rules", "rotated"],
      ["mine", "write", old],
    ]);
    expect(boxes.get("mine").files.get(old)).toContain("rotated");
    expect(boxes.get("mine").files.get(`${APP}/unsaved.ts`)).toBe("work");
    expect(ran("mine").some((command) => command.includes("install"))).toBe(false);
  });

  test("the rules are set again on every resume, unchanged or not", async () => {
    const it = box("mine", { state: "paused", files: READY });
    await host.openBuilderSandbox(sessionId, "mine");
    it.state = "paused";
    await host.openBuilderSandbox(sessionId, "mine");
    expect(events.filter(([, what]) => what === "rules")).toHaveLength(2);
  });

  test("stays asleep, and is not given up, while the platform cannot give its rules", async () => {
    box("mine", { state: "paused", files: READY });
    platform.down = true;
    await expect(host.openBuilderSandbox(sessionId, "mine")).rejects.toThrow("fetch failed");
    expect(boxes.get("mine").state).toBe("paused");
    expect([...boxes.keys()]).toEqual(["mine"]);
  });

  for (const [why, broken] of [
    ["cannot be resumed", { cannotResume: true }],
    ["does not take its rules", { rulesFail: true }],
  ]) {
    test(`one that ${why} is replaced by a fresh one and killed`, async () => {
      Object.assign(box("mine", { state: "paused", files: READY }), broken);
      const { sandbox, started } = await host.openBuilderSandbox(sessionId, "mine");
      expect(sandbox.sandboxId).toStartWith("fresh");
      expect(started).toBe(true);
      expect([...boxes.keys()]).toEqual([bare(sandbox)]);
    });
  }

  test("a server started with certificates E2B has since changed is restarted", async () => {
    box("mine", {
      state: "paused",
      files: READY,
      run: (command) => (command.includes("cmp -s") ? new E2BExitError({ exitCode: 1, stdout: "", stderr: "" }) : null),
    });
    // Between the stop and the start is a second, which here is none.
    const real = globalThis.setTimeout;
    spies.push(spyOn(globalThis, "setTimeout").mockImplementation((act, ms, ...rest) => real(act, ms === 1_000 ? 0 : ms, ...rest)));
    await host.openBuilderSandbox(sessionId, "mine");
    expect(ran("mine").some((command) => command.startsWith("pkill"))).toBe(true);
  });

  test("is not taken for a running one by a changed value or the next turn", async () => {
    const { sandbox } = await host.openBuilderSandbox(sessionId, null);
    expect(await host.refreshPreviewEnv(sessionId)).toBe("updated");
    boxes.get(bare(sandbox)).state = "paused";
    expect(await host.refreshPreviewEnv(sessionId)).toBe("asleep");
    expect(await host.awakeSandbox(sessionId)).toBeUndefined();
  });

  test("paused under a turn, it is the same one the turn goes on in; one that died is not", async () => {
    const { sandbox } = await host.openBuilderSandbox(sessionId, null);
    const id = sandbox.sandboxId;
    boxes.get(bare(sandbox)).state = "paused";
    expect((await host.recoverBuilderSandbox(sessionId, id)).sandboxId).toBe(id);
    boxes.delete(bare(sandbox));
    expect(await host.recoverBuilderSandbox(sessionId, id)).toBeNull();
    expect(boxes.size).toBe(0);
  });

  test("is killed with its app, paused or not", async () => {
    box("mine", { state: "paused", files: READY });
    await host.stopBuilderSandbox(sessionId, "mine");
    expect(boxes.size).toBe(0);
  });
});

// A provider whose stopped machine keeps its disk alone and whose requests
// get no headers on the way out, put in the first one's place.
describe("a provider that keeps no memory and adds no headers", () => {
  const entry = PROVIDERS[0];
  const { load } = entry;
  let made, disks;

  /** Serving only while its server runs, which a stop ends. */
  function machine(id) {
    const it = disks.get(id);
    return {
      sandboxId: id,
      isRunning: async () => it.state === "running",
      setTimeout: async () => {},
      pause: async () => {},
      kill: async () => void disks.delete(id),
      expose: async (port) => ({ origin: `https://${id}-${port}.port.test`, headers: { cookie: `_auth=${id}` } }),
      commands: {
        run: async (command) => {
          if (command.includes("http_code") && !it.serving) throw new CommandExitError({ exitCode: 7, stdout: "000", stderr: "" });
          return { exitCode: 0, stdout: command.includes("http_code") ? "200" : "", stderr: "" };
        },
        start: async (command) => {
          if (command.includes("dev")) it.serving = ++it.starts;
          return { pid: 1, kill: async () => {} };
        },
      },
      files: {
        exists: async (path) => it.files.has(path),
        read: async (path) => {
          if (!it.files.has(path)) throw new Error("not found");
          return it.files.get(path);
        },
        write: async (path, data) => {
          for (const file of Array.isArray(path) ? path : [{ path, data }]) it.files.set(file.path, file.data);
        },
        remove: async (path) => void it.files.delete(path),
      },
    };
  }
  const stop = (id) => Object.assign(disks.get(id), { state: "paused", serving: 0 });

  beforeEach(() => {
    process.env[entry.key] = "test";
    made = [];
    disks = new Map();
    entry.load = async () => ({
      create: async (options) => {
        const id = `m${made.push(options)}`;
        disks.set(id, { state: "running", serving: 0, starts: 0, files: new Map(Object.entries(READY)) });
        return machine(id);
      },
      connect: async (id) => (disks.has(id) ? (Object.assign(disks.get(id), { state: "running" }), machine(id)) : null),
      info: async (id) => (disks.has(id) ? { sandboxId: id, state: disks.get(id).state } : null),
      find: async () => [],
      kill: async (id) => disks.delete(id),
      image: async () => null,
    });
  });
  afterEach(() => {
    delete process.env[entry.key];
    entry.load = load;
  });

  test("a new app is made there, and its address is kept with what opens it", async () => {
    const { sandbox } = await host.openBuilderSandbox(sessionId, null);
    expect(sandbox.sandboxId).toBe(rememberedId(entry.id, "m1"));
    expect(made[0]).toMatchObject({ kind: "app" });
    expect(E2B.create).not.toHaveBeenCalled();
    expect(platform.preview).toMatchObject({
      sandboxId: rememberedId(entry.id, "m1"),
      previewUrl: "https://m1-3000.port.test",
      trafficHeaders: { cookie: "_auth=m1" },
    });
  });

  test("resumed, its files are there and its server is started again", async () => {
    const { sandbox } = await host.openBuilderSandbox(sessionId, null);
    disks.get("m1").files.set(`${APP}/unsaved.ts`, "work");
    expect(disks.get("m1").starts).toBe(1);
    stop("m1");
    const again = await host.openBuilderSandbox(sessionId, sandbox.sandboxId);
    expect(again).toMatchObject({ started: true, sandbox: { sandboxId: sandbox.sandboxId } });
    expect(disks.get("m1")).toMatchObject({ state: "running", starts: 2 });
    expect(disks.get("m1").files.get(`${APP}/unsaved.ts`)).toBe("work");
    expect(made).toHaveLength(1);
  });

  test("the app gets passes for the owner's keys, not placeholders", async () => {
    await host.openBuilderSandbox(sessionId, null);
    expect(disks.get("m1").files.get(`${APP}/.env.local`)).toContain('KEY="casuro-relay:current"');
  });

  test("an app from before stays on the machine it has", async () => {
    box("mine", { state: "paused", files: READY });
    const { sandbox } = await host.openBuilderSandbox(sessionId, "mine");
    expect(sandbox.sandboxId).toBe("mine");
    expect(made).toEqual([]);
    expect(boxes.get("mine").files.get(`${APP}/.env.local`)).toContain('KEY="current"');
  });

  test("is killed with its app", async () => {
    const { sandbox } = await host.openBuilderSandbox(sessionId, null);
    await host.stopBuilderSandbox(sessionId, sandbox.sandboxId);
    expect(disks.size).toBe(0);
    expect(await machines.info(sandbox.sandboxId)).toBeNull();
  });
});

describe("the workspace of a fresh sandbox", () => {
  const installs = (id) => ran(id).filter((command) => command.includes("bun install"));

  test("a new app installs the starter, exactly as its lockfile says, once", async () => {
    const { sandbox } = box("new", { files: { [`${APP}/package.json`]: "{}" } });
    expect(await prepareWorkspace(sandbox, sessionId, null)).toBe("starter");
    expect(installs("new")).toEqual(["bun install --frozen-lockfile"]);
  });

  test("a saved app installs its own packages, once, and never the starter's", async () => {
    platform.bundle = "https://bucket.test/repo";
    const { sandbox, ...it } = box("restored");
    expect(await prepareWorkspace(sandbox, sessionId, "abc1234")).toBe("restored");
    expect(it.files.has(`${APP}/package.json`)).toBe(false);
    expect(installs("restored")).toHaveLength(1);
  });

  test("a saved app whose packages do not install still opens", async () => {
    platform.bundle = "https://bucket.test/repo";
    const { sandbox } = box("broken", { run: (command) => (command.includes("bun install") ? new Error("no such package") : null) });
    expect(await prepareWorkspace(sandbox, sessionId, null)).toBe("restored");
  });

  test("a restore that was cut short is done again, not taken for the app", async () => {
    platform.bundle = "https://bucket.test/repo";
    const { sandbox } = box("half", {
      files: { [`${APP}/.git/HEAD`]: "ref" },
      run: (command) => (command.includes("rev-parse -q --verify") ? Object.assign(new Error("no commit"), { exitCode: 1 }) : null),
    });
    expect(await prepareWorkspace(sandbox, sessionId, null)).toBe("restored");
  });
});

test("an opening's steps are timed for the log", () => {
  let at = 0;
  const timer = stepTimer(() => at);
  at = 700;
  timer.done("resumed");
  at = 1_200;
  timer.done("serving");
  expect(timer.summary()).toBe("1.2s (resumed 0.7s, serving 0.5s)");
});

describe("an app whose own setup is still running", () => {
  const refusal = (data) => Object.assign(new Error("Server Error"), { data });

  test("is waited for", async () => {
    let asked = 0;
    const read = async () => {
      if (++asked < 3) throw refusal("This app is still being set up");
      return "values";
    };
    expect(await onceSetUp(read, 1_000, 1)).toBe("values");
    expect(asked).toBe(3);
  });

  test("is not waited for forever, and any other failure is told at once", async () => {
    await expect(onceSetUp(async () => { throw refusal("This app is still being set up"); }, 5, 1)).rejects.toThrow("Server Error");
    let asked = 0;
    await expect(onceSetUp(async () => { asked++; throw refusal("This app was deleted"); }, 1_000, 1)).rejects.toThrow();
    expect(asked).toBe(1);
  });
});
