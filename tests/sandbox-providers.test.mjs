import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

// What every provider of cloud machines promises
// (apps/agents/flue/src/sandboxes/providers/types.ts), run against each one
// in the list with a fake of its API. A provider added to the list without a
// fake here fails.

const flue = `${import.meta.dir}/../apps/agents/flue`;

/** A pretend account: machines with files, labels and a state, and the few commands the tests and the providers use. */
function account() {
  const machines = new Map();
  let seq = 0;
  const shell = (one, command) => {
    const lines = command.split("\n");
    const cd = /^cd '(.*)' \|\| exit 1$/.exec(lines[0]);
    const cmd = (cd ? lines.slice(1) : lines).join("\n");
    const at = (path) => [...one.files.keys()].filter((name) => name === path || name.startsWith(`${path}/`));
    let hit;
    if ((hit = /^if \[ -e '(.*)' \]/.exec(cmd))) return { exitCode: 0, stdout: at(hit[1]).length ? "yes\n" : "", stderr: "" };
    if ((hit = /^stat -L -c %F '(.*?)'/.exec(cmd))) {
      if (!at(hit[1]).length) return { exitCode: 1, stdout: "", stderr: "No such file" };
      return { exitCode: 0, stdout: one.files.has(hit[1]) ? "regular file\n" : "directory\n", stderr: "" };
    }
    if ((hit = /^find '(.*)'\/ /.exec(cmd))) {
      const names = new Set(at(hit[1]).map((name) => name.slice(hit[1].length + 1).split("/")[0]));
      return { exitCode: 0, stdout: [...names].map((name) => `${name}\n`).join(""), stderr: "" };
    }
    if ((hit = /^mkdir -p '(.*)'$/.exec(cmd))) return { exitCode: 0, stdout: "", stderr: "" };
    if ((hit = /^rm -r '(.*)'$/.exec(cmd))) {
      const gone = at(hit[1]);
      for (const name of gone) one.files.delete(name);
      return { exitCode: gone.length ? 0 : 1, stdout: "", stderr: "" };
    }
    if (cmd === "say hello") return { exitCode: 0, stdout: "hello\n", stderr: "" };
    if (cmd === "say where") return { exitCode: 0, stdout: cd?.[1] ?? "", stderr: "" };
    if (cmd === "fail") return { exitCode: 3, stdout: "some", stderr: "why" };
    if (cmd === "hang") return null;
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  return {
    machines,
    shell,
    add(fields) {
      const one = { id: `m${++seq}`, files: new Map(), labels: {}, state: "running", ttl: 0, commands: [], ...fields };
      machines.set(one.id, one);
      return one;
    },
  };
}

const bytes = async (data) =>
  typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status, code) => json({ ok: false, code, message: "no" }, status);

// ---- Boat: its HTTP API ----

function fakeBoat(world) {
  const real = globalThis.fetch;
  const shown = (one) => ({
    id: one.id, name: one.id, state: one.state, labels: one.labels, desktopAvailable: false, snapshotAvailable: true,
    stoppedAt: one.stoppedAt, dataExpiredAt: one.dataExpiredAt,
  });
  const running = new Map();
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.host !== "boat.dev") throw new Error(`unexpected request to ${url.host}`);
    const path = url.pathname.replace("/api/v1", "");
    const body = init.body ? JSON.parse(init.body) : {};
    const method = init.method ?? "GET";
    if (path === "/sandboxes" && method === "GET") {
      const labels = url.searchParams.getAll("label").flatMap((l) => l.split(","));
      const all = [...world.machines.values()].filter((m) => labels.every((l) => `${m.labels[l.split("=")[0]]}` === l.split("=")[1]));
      return json({ ok: true, type: "sandbox.list", sandboxes: all.map(shown), pageInfo: { hasMore: false, nextCursor: null } });
    }
    if (path === "/sandboxes" && method === "POST") {
      expect(body.noEnv).toBe(true);
      return json({ ok: true, sandbox: shown(world.add({ labels: body.labels, ttl: body.ttlSeconds })) }, 202);
    }
    const [, , id, what, ...rest] = path.split("/");
    const one = world.machines.get(id);
    if (!one) return refuse(404, "sandbox_not_found");
    if (!what) {
      if (method === "DELETE") {
        world.machines.delete(id);
        return json({ ok: true, operation: {} }, 202);
      }
      if (method === "PATCH") {
        if (body.labels) one.labels = body.labels;
        if (body.ttlSeconds) one.ttl = body.ttlSeconds;
      }
      return json({ ok: true, sandbox: shown(one) });
    }
    if (what === "fork") {
      if (one.state !== "archived") return refuse(409, "sandbox_not_ready");
      expect(body.noEnv).toBe(true);
      return json({ ok: true, sandbox: shown(world.add({ labels: body.labels, ttl: body.ttlSeconds, files: new Map(one.files) })) }, 202);
    }
    if (what === "stop") return (one.state = "archived"), json({ ok: true, sandbox: shown(one) }, 202);
    if (what === "resume" && one.dataExpiredAt) return refuse(409, "snapshot_data_expired");
    if (what === "resume" && one.refused) return refuse(one.refused, "refused");
    // One that is up keeps its deadline, as the real one does.
    if (what === "resume" && one.state === "running") return json({ ok: true, sandbox: shown(one) }, 202);
    if (what === "resume") return (one.state = "running"), (one.ttl = body.ttlSeconds), json({ ok: true, sandbox: shown(one) }, 202);
    if (one.state !== "running") return refuse(409, "sandbox_not_ready");
    if (what === "ports" || what === "host") {
      const address = `https://sub-${id}-${body.port}.on.boat.dev/`;
      return json({ ok: true, type: "port", url: body.public ? address : `${address}?_token=secret-${id}` });
    }
    if (what === "files") {
      if (method === "GET") {
        const data = one.files.get(url.searchParams.get("path"));
        return data ? json({ ok: true, type: "file", path: "", encoding: "base64", content: Buffer.from(data).toString("base64") }) : refuse(404, "file_not_found");
      }
      one.files.set(body.path, Buffer.from(body.content, "base64"));
      return json({ ok: true, type: "file" });
    }
    if (what === "command" || what === "commands") {
      if (rest.includes("stop") || method === "DELETE") return json({ ok: true });
      if (method === "POST") {
        one.commands.push(body.command);
        const result = world.shell(one, body.command);
        if (body.detached) {
          running.set(running.size + 1, result);
          return json({ ok: true, type: "command.started", success: true, processId: running.size, pid: 9, command: body.command, startedAt: new Date() }, 202);
        }
        if (!result) return json({ ok: true, type: "command", success: false, sandboxId: id, command: body.command, exitCode: null, stdout: "", stderr: "", timedOut: true });
        return json({ ok: true, type: "command", success: true, sandboxId: id, command: body.command, timedOut: false, ...result });
      }
      const result = running.get(Number(rest[0]));
      const stream = new ReadableStream({
        start(controller) {
          const say = (frame) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(frame)}\n`));
          if (!result) return void init.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
          if (result.stdout) say({ type: "stdout", data: result.stdout, nextOffset: result.stdout.length });
          if (result.stderr) say({ type: "stderr", data: result.stderr, nextOffset: result.stderr.length });
          say({ type: "exit", exitCode: result.exitCode, timedOut: false });
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
    }
    throw new Error(`the fake has no ${method} ${path}`);
  };
  return () => void (globalThis.fetch = real);
}

// ---- E2B: the part of its SDK that is used ----

const sdk = await import(`${flue}/node_modules/e2b/dist/index.js`);
let e2bWorld;
class FakeSandbox {
  constructor(one) {
    this.one = one;
    this.sandboxId = one.id;
    this.trafficAccessToken = one.open ? undefined : `secret-${one.id}`;
    const here = () => {
      if (one.state !== "running" || !e2bWorld.machines.has(one.id)) throw new sdk.NotFoundError("not running");
      return one;
    };
    this.commands = {
      run: async (command, options = {}) => {
        here().commands.push(command);
        const cwd = options.cwd ? `cd '${options.cwd}' || exit 1\n` : "";
        const result = e2bWorld.shell(one, cwd + command);
        if (options.background) return { pid: 7, wait: async () => result, kill: async () => true };
        if (!result) throw new sdk.TimeoutError("deadline exceeded");
        if (result.stdout) options.onStdout?.(result.stdout);
        if (result.exitCode) throw new sdk.CommandExitError({ ...result, error: "" });
        return result;
      },
    };
    const run = (command) => e2bWorld.shell(here(), command);
    const abs = (path) => (path.startsWith("/") ? path : `/home/user/${path}`);
    this.files = {
      read: async (path, options) => {
        const data = here().files.get(abs(path));
        if (!data) throw new sdk.NotFoundError("no such file");
        return options?.format === "bytes" ? new Uint8Array(data) : new TextDecoder().decode(data);
      },
      write: async (to, data) => {
        for (const file of typeof to === "string" ? [{ path: to, data }] : to) {
          expect(file.data instanceof Uint8Array).toBe(false);
          here().files.set(abs(file.path), await bytes(file.data));
        }
      },
      exists: async (path) => run(`if [ -e '${abs(path)}' ]`).stdout !== "",
      getInfo: async (path) => ({ type: run(`stat -L -c %F '${abs(path)}'`).stdout.startsWith("dir") ? "dir" : "file" }),
      list: async (path) => run(`find '${abs(path)}'/ `).stdout.split("\n").filter(Boolean).map((name) => ({ name })),
      makeDir: async () => true,
      remove: async (path) => {
        if (run(`rm -r '${abs(path)}'`).exitCode) throw new sdk.NotFoundError("no such file");
      },
    };
  }
  static async create(template, options) {
    const lifecycle = options.lifecycle?.onTimeout;
    return new FakeSandbox(e2bWorld.add({
      template, labels: options.metadata ?? {}, ttl: options.timeoutMs / 1000, onTimeout: lifecycle,
      open: options.network?.allowPublicTraffic !== false,
    }));
  }
  static async connect(id, options) {
    const one = e2bWorld.machines.get(id);
    if (!one) throw new sdk.NotFoundError("gone");
    one.state = "running";
    one.ttl = options.timeoutMs / 1000;
    return new FakeSandbox(one);
  }
  static info = (one) => ({ sandboxId: one.id, state: one.state === "running" ? "running" : "paused", metadata: one.labels, templateId: one.template });
  static async getInfo(id) {
    const one = e2bWorld.machines.get(id);
    if (!one) throw new sdk.NotFoundError("gone");
    return FakeSandbox.info(one);
  }
  static list({ query }) {
    const all = [...e2bWorld.machines.values()].filter((m) => Object.entries(query.metadata).every(([k, v]) => m.labels[k] === v));
    return { hasNext: true, async nextItems() { this.hasNext = false; return all.map(FakeSandbox.info); } };
  }
  static kill = async (id) => e2bWorld.machines.delete(id);
  getHost = (port) => `${port}-${this.one.id}.e2b.app`;
  isRunning = async () => this.one.state === "running" && e2bWorld.machines.has(this.one.id);
  setTimeout = async (ms) => void (this.one.ttl = ms / 1000);
  pause = async () => void (this.one.state = "paused");
  kill = () => FakeSandbox.kill(this.one.id);
}
for (const [name, value] of [["e2b", { ...sdk, Sandbox: FakeSandbox }], ["@e2b/desktop", { Sandbox: FakeSandbox }]]) {
  for (const file of ["index.js", "index.mjs"]) mock.module(`${flue}/node_modules/${name}/dist/${file}`, () => value);
}
const FAKES = {
  boat: (world) => fakeBoat(world),
  e2b: (world) => ((e2bWorld = world), () => {}),
};

const { PROVIDERS, machines, rememberedId, chosenProvider, CommandExitError, CommandTimeoutError } = await import(`${flue}/src/sandboxes/providers/index.ts`);
const { RECIPES } = await import(`${flue}/src/sandboxes/images/recipe.ts`);
const [firstStep] = RECIPES.desktop.steps;

const VARS = ["SANDBOX_PROVIDER", "BOAT_BASE_URL", "E2B_DESKTOP_TEMPLATE", "E2B_APP_TEMPLATE", ...PROVIDERS.map((p) => p.key)];
const before = Object.fromEntries(VARS.map((name) => [name, process.env[name]]));
const log = console.log;
beforeEach(() => {
  for (const name of VARS) delete process.env[name];
  process.env.E2B_DESKTOP_TEMPLATE = "mate-desktop";
  process.env.E2B_APP_TEMPLATE = "app";
  console.log = () => {};
});
afterEach(() => {
  console.log = log;
  for (const name of VARS) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
});

for (const entry of PROVIDERS) {
  describe(entry.name, () => {
    let world, undo;
    beforeEach(() => {
      expect(FAKES[entry.id], `no fake for ${entry.id}`).toBeFunction();
      world = account();
      undo = FAKES[entry.id](world);
      process.env[entry.key] = "test-key";
    });
    afterEach(() => undo());
    const make = (options = {}) => machines.create({ kind: "desktop", timeoutMs: 60_000, labels: { who: "me" }, ...options });
    const behind = (machine) => world.machines.get(machine.sandboxId.split(":").at(-1));

    test("a machine is remembered by its provider and found again", async () => {
      const machine = await make();
      expect(machine.sandboxId).toBe(rememberedId(entry.id, behind(machine).id));
      expect(await machine.isRunning()).toBe(true);
      expect(await machines.info(machine.sandboxId)).toMatchObject({ sandboxId: machine.sandboxId, state: "running", labels: { who: "me" } });
      expect((await machines.find({ who: "me" })).map((m) => m.sandboxId)).toEqual([machine.sandboxId]);
      expect(await machines.find({ who: "else" })).toEqual([]);
    });

    test("paused it keeps its files, and comes back as itself", async () => {
      const machine = await make();
      await machine.files.write("/home/user/kept.txt", "kept");
      await machine.pause();
      expect(await machine.isRunning()).toBe(false);
      expect((await machines.info(machine.sandboxId)).state).toBe("paused");
      const again = await machines.connect(machine.sandboxId, { timeoutMs: 120_000 });
      expect(again.sandboxId).toBe(machine.sandboxId);
      expect(await again.files.read("/home/user/kept.txt")).toBe("kept");
      expect(behind(again).ttl).toBe(120);
      await again.setTimeout(300_000);
      expect(behind(again).ttl).toBe(300);
    });

    test("deleted it is gone for good", async () => {
      const machine = await make();
      expect(await machines.kill(machine.sandboxId)).toBe(true);
      expect(await machines.kill(machine.sandboxId)).toBe(false);
      expect(await machines.info(machine.sandboxId)).toBeNull();
      expect(await machines.connect(machine.sandboxId, { timeoutMs: 1000 })).toBeNull();
    });

    test("a command answers, fails with its exit code, and runs out of time", async () => {
      const { commands } = await make();
      expect(await commands.run("say hello")).toEqual({ exitCode: 0, stdout: "hello\n", stderr: "" });
      expect((await commands.run("say where", { cwd: "/home/user/app" })).stdout).toBe("/home/user/app");
      const failed = await commands.run("fail").catch((error) => error);
      expect(failed).toBeInstanceOf(CommandExitError);
      expect(failed).toMatchObject({ exitCode: 3, stdout: "some", stderr: "why" });
      const late = await commands.run("hang", { timeoutMs: 1000 }).catch((error) => error);
      expect(late).toBeInstanceOf(CommandTimeoutError);
      expect(late.exitCode).toBeUndefined();
    });

    test("a long command is heard as it goes, and fails the same way", async () => {
      const { commands } = await make();
      const heard = [];
      const done = await commands.run("say hello", { timeoutMs: 15 * 60_000, onStdout: (text) => heard.push(text) });
      expect(done).toEqual({ exitCode: 0, stdout: "hello\n", stderr: "" });
      expect(heard.join("")).toBe("hello\n");
      expect(await commands.run("fail", { timeoutMs: 15 * 60_000 }).catch((error) => error.exitCode)).toBe(3);
      const program = await commands.start("hang");
      await program.kill();
    });

    test("files", async () => {
      const { files } = await make();
      await files.write([{ path: "/home/user/d/a", data: "a" }, { path: "/home/user/d/b", data: new Uint8Array([0, 255]) }]);
      await files.write("in-home", new Blob(["blob"]));
      expect(await files.read("/home/user/in-home")).toBe("blob");
      expect([...(await files.read("/home/user/d/b", { format: "bytes" }))]).toEqual([0, 255]);
      expect((await files.list("/home/user/d")).sort()).toEqual(["a", "b"]);
      expect((await files.info("/home/user/d")).type).toBe("dir");
      expect((await files.info("/home/user/d/a")).type).toBe("file");
      await files.remove("/home/user/d/a");
      expect(await files.exists("/home/user/d/a")).toBe(false);
      expect(await files.exists("/home/user/d/b")).toBe(true);
      await expect(files.remove("/home/user/d/a")).rejects.toThrow();
      await expect(files.read("/home/user/d/a")).rejects.toThrow();
    });

    test("a screen's port is open, an app's asks for what expose() gives", async () => {
      const screen = await (await make()).expose(6090);
      expect(screen.origin).toMatch(/^https:\/\/[^/?]+$/);
      expect(screen.headers).toEqual({});
      const app = await (await make({ kind: "app" })).expose(3000);
      expect(app.origin).toMatch(/^https:\/\/[^/?]+$/);
      expect(Object.values(app.headers).join()).toContain("secret-");
    });

    test("only a disposable machine is marked to be deleted at its deadline", async () => {
      const kept = behind(await make({ kind: "app" }));
      const disposable = behind(await make({ kind: "app", disposable: true }));
      const marked = (one) => one.onTimeout === "kill" || one.labels["casuro-disposable"] === "yes";
      expect([marked(kept), marked(disposable)]).toEqual([false, true]);
    });
  });
}

describe("Boat's image", () => {
  let world, undo;
  beforeEach(() => {
    world = account();
    undo = fakeBoat(world);
    process.env.BOAT_API_KEY = "test-key";
  });
  afterEach(() => undo());
  const images = () => [...world.machines.values()].filter((m) => m.labels["casuro-image"]);
  const make = () => machines.create({ kind: "desktop", timeoutMs: 60_000 });

  test("is built once, with others waiting for it, and stays stopped", async () => {
    await Promise.all([make(), make()]);
    await make();
    expect(images()).toHaveLength(1);
    expect(images()[0]).toMatchObject({ state: "archived", commands: [...RECIPES.desktop.steps.map((step) => step.run), RECIPES.desktop.check] });
    expect(world.machines.size).toBe(4);
  });

  test("is built again when it is gone", async () => {
    await make();
    const [first] = images();
    world.machines.delete(first.id);
    await make();
    expect(images()).toHaveLength(1);
    expect(images()[0].id).not.toBe(first.id);
  });

  test("that could not be built leaves nothing behind", async () => {
    const shell = world.shell;
    world.shell = (one, command) => (command === firstStep.run ? { exitCode: 1, stdout: "", stderr: "" } : shell(one, command));
    await expect(make()).rejects.toThrow(`"${firstStep.name}" failed: exit status 1`);
    expect(world.machines.size).toBe(0);
  });
});

describe("Boat's 14 days", () => {
  const day = 24 * 60 * 60 * 1000;
  const setTimer = globalThis.setTimeout;
  let world, undo, waits;
  beforeEach(() => {
    world = account();
    undo = fakeBoat(world);
    process.env.BOAT_API_KEY = "test-key";
    waits = [];
    // Its deadline stops a renewed machine while the round waits for the next.
    globalThis.setTimeout = (call, ms, ...rest) => {
      if (ms !== 300_000) return setTimer(call, ms, ...rest);
      waits.push(ms);
      expect([...world.machines.values()].filter((m) => m.ttl === 120 && m.state === "running")).toHaveLength(1);
      for (const one of world.machines.values()) if (one.ttl === 120) Object.assign(one, { state: "archived", stoppedAt: new Date() });
      return setTimer(call, 0, ...rest);
    };
  });
  afterEach(() => {
    globalThis.setTimeout = setTimer;
    undo();
  });
  const stopped = (days, labels, more = {}) => world.add({ state: "archived", stoppedAt: new Date(Date.now() - days * day), labels, ...more });
  const renewed = () => [...world.machines.values()].filter((m) => m.ttl === 120).map((m) => m.id);

  test("every stopped machine that is to stay is started before they are over, one after another", async () => {
    const mate = stopped(10.1, { "casuro-machine": "desktop" });
    const app = stopped(13, { "casuro-machine": "app", purpose: "x" });
    const picture = stopped(11, { "casuro-image": RECIPES.desktop.name });
    stopped(9, { "casuro-machine": "desktop" });
    stopped(12, { "casuro-machine": "app", "casuro-disposable": "yes" });
    stopped(12, { "casuro-machine": "app", "casuro-may-go": "yes" });
    stopped(12, { "casuro-image-building": RECIPES.desktop.name });
    stopped(12, { somebody: "else" });
    stopped(20, { "casuro-machine": "desktop" }, { dataExpiredAt: new Date() });
    world.add({ labels: { "casuro-machine": "desktop" } });
    await Promise.all([machines.renew(), machines.renew()]);
    expect(renewed()).toEqual([mate.id, app.id, picture.id]);
    expect(waits).toEqual([300_000, 300_000]);
    world.machines.get(picture.id).stoppedAt = new Date();
    for (const one of world.machines.values()) one.ttl = 0;
    await machines.renew();
    expect(renewed()).toEqual([]);
  });

  test("one Boat will not start is left for the next day, and a limit ends the round", async () => {
    const error = console.error;
    console.error = () => {};
    const forbidden = stopped(13, { "casuro-machine": "desktop" }, { refused: 403 });
    const fine = stopped(12, { "casuro-machine": "desktop" });
    const limited = stopped(11.5, { "casuro-machine": "desktop" }, { refused: 429 });
    stopped(11, { "casuro-machine": "desktop" });
    await machines.renew();
    console.error = error;
    expect(renewed()).toEqual([fine.id]);
    expect([forbidden.state, limited.state]).toEqual(["archived", "archived"]);
  });

  test("a computer opened while it is renewed gets a deadline of its own", async () => {
    const one = stopped(11, { "casuro-machine": "desktop" });
    await machines.renew();
    await machines.connect(`boat:${one.id}`, { timeoutMs: 900_000 });
    expect(one).toMatchObject({ state: "running", ttl: 900 });
    await machines.renew();
    expect(one.ttl).toBe(900);
  });

  test("a machine they were over for is gone, and said to be", async () => {
    const one = stopped(20, { "casuro-machine": "desktop" }, { dataExpiredAt: new Date() });
    const warn = console.warn;
    const said = [];
    console.warn = (text) => said.push(text);
    expect(await machines.connect(`boat:${one.id}`, { timeoutMs: 1000 })).toBeNull();
    console.warn = warn;
    expect(said.join()).toContain("Boat deleted its disk");
  });

  test("only a machine with a time it is kept for may go", async () => {
    await machines.create({ kind: "desktop", timeoutMs: 1000 });
    await machines.create({ kind: "app", timeoutMs: 1000, pausedForMs: 3 * day });
    const labels = [...world.machines.values()].filter((m) => m.labels["casuro-machine"]).map((m) => [m.labels["casuro-machine"], m.labels["casuro-may-go"]]);
    expect(labels).toEqual([["desktop", undefined], ["app", "yes"]]);
  });
});

test("the agent server is asked once a day, by its own token", async () => {
  const { renew } = await import("../apps/web/convex/mates/machines.ts");
  const saved = { url: process.env.FLUE_MATE_URL, token: process.env.FLUE_MATE_TOKEN };
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => (asked.push([url, init.method, init.headers.Authorization]), json({ started: true }, 202));
  Object.assign(process.env, { FLUE_MATE_URL: "https://flue.example/", FLUE_MATE_TOKEN: "t" });
  try {
    await renew._handler({}, {});
    expect(asked).toEqual([["https://flue.example/jobs/renew-machines", "POST", "Bearer t"]]);
  } finally {
    globalThis.fetch = real;
    for (const [name, value] of [["FLUE_MATE_URL", saved.url], ["FLUE_MATE_TOKEN", saved.token]]) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

describe("the choice", () => {
  const set = (vars) => Object.assign(process.env, vars);
  test("the first in the list with a key, or the one asked for", () => {
    expect(chosenProvider()).toBeNull();
    set({ E2B_API_KEY: "k" });
    expect(chosenProvider().id).toBe("e2b");
    set({ BOAT_API_KEY: "k" });
    expect(chosenProvider().id).toBe("boat");
    set({ SANDBOX_PROVIDER: "e2b" });
    expect(chosenProvider().id).toBe("e2b");
    set({ SANDBOX_PROVIDER: "other" });
    expect(chosenProvider).toThrow("it can be boat or e2b");
    set({ SANDBOX_PROVIDER: "boat", BOAT_API_KEY: "" });
    expect(chosenProvider).toThrow("BOAT_API_KEY is not set");
  });

  test("without a key a new machine is refused with one clear line", async () => {
    await expect(machines.create({ kind: "desktop", timeoutMs: 1000 })).rejects.toThrow("Cloud computers are off on this server: set BOAT_API_KEY or E2B_API_KEY.");
  });

  test("a machine is reached at its own provider, also one from before ids said which", async () => {
    e2bWorld = account();
    const old = e2bWorld.add({});
    set({ BOAT_API_KEY: "k", E2B_API_KEY: "k" });
    expect((await machines.connect(old.id, { timeoutMs: 1000 })).sandboxId).toBe(old.id);
    expect((await machines.connect(`e2b:${old.id}`, { timeoutMs: 1000 })).sandboxId).toBe(old.id);
    delete process.env.E2B_API_KEY;
    expect(await machines.connect(`e2b:${old.id}`, { timeoutMs: 1000 })).toBeNull();
  });
});

describe("a mate's computer (desktop.ts) on Boat", () => {
  let world, undo, connectDesktop;
  beforeEach(async () => {
    world = account();
    undo = fakeBoat(world);
    process.env.BOAT_API_KEY = "test-key";
    ({ connectDesktop } = await import(`${flue}/src/sandboxes/desktop.ts`));
  });
  afterEach(() => undo());

  test("a paused one is resumed by the id that is remembered, and a new one is made only when it is gone", async () => {
    const first = await connectDesktop("one", {});
    await first.pause();
    const hint = first.sandboxId;
    expect((await connectDesktop("another process", { hint })).sandboxId).toBe(hint);
    world.machines.delete(hint.split(":").at(-1));
    expect((await connectDesktop("one", {})).sandboxId).not.toBe(hint);
  });

  test("no new one is made while Boat cannot say", async () => {
    const first = await connectDesktop("two", {});
    const count = world.machines.size;
    const { fetch } = globalThis;
    globalThis.fetch = async () => refuse(500, "internal");
    await expect(connectDesktop("two", {})).rejects.toThrow("internal");
    globalThis.fetch = fetch;
    expect(world.machines.size).toBe(count);
    expect((await connectDesktop("two", {})).sandboxId).toBe(first.sandboxId);
  });
});
