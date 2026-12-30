// The images machines start from: the recipes run through bash, and Boat's
// maker (providers/boat-images.ts) against a fake of its API.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

let machines, commands, exitCodes, calls, before;
beforeEach(() => {
  machines = new Map();
  commands = [];
  exitCodes = {};
  calls = [];
  // Put back after each test: other files' tests run in the same process.
  before = { fetch: globalThis.fetch, key: process.env.BOAT_API_KEY };
  process.env.BOAT_API_KEY = "boat_test";
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith("https://boat.dev/api/v1/")) throw new Error(`unexpected request to ${request.url}`);
    return await boat(request);
  };
});
afterEach(() => {
  globalThis.fetch = before.fetch;
  if (before.key === undefined) delete process.env.BOAT_API_KEY;
  else process.env.BOAT_API_KEY = before.key;
});

const machine = (id, over = {}) => ({
  id, name: id, state: "ready", labels: {}, desktopAvailable: true, snapshotAvailable: true, createdAt: new Date().toISOString(), ...over,
});

async function boat(request) {
  const url = new URL(request.url);
  const [, , id, action, process] = url.pathname.replace("/api/v1", "").split("/");
  const body = ["POST", "PUT", "PATCH"].includes(request.method) ? await request.json().catch(() => ({})) : {};
  calls.push(`${request.method} ${url.pathname}`);
  const one = machines.get(id);
  const answer = (extra = {}) => Response.json({ ok: true, type: "x", success: true, ...extra });
  if (!id && request.method === "GET") {
    const wanted = url.searchParams.getAll("label").map((label) => label.split("="));
    const found = [...machines.values()].filter((m) => wanted.every(([k, v]) => m.labels[k] === v));
    return answer({ sandboxes: found, pageInfo: { nextCursor: null, hasMore: false, limit: 100 } });
  }
  if (!id) {
    const made = machine("bx_new", { labels: body.labels, made: body });
    machines.set(made.id, made);
    return answer({ sandbox: made });
  }
  if (!one) return Response.json({ ok: false, code: "not_found", message: "No such machine." }, { status: 404 });
  if (request.method === "DELETE") {
    expect(request.headers.get("x-ascii-confirm-delete")).toBe(id);
    machines.delete(id);
    return answer({ operation: {} });
  }
  if (request.method === "PATCH") Object.assign(one, body);
  if (action === "stop") Object.assign(one, { state: "archived", stoppedAt: new Date().toISOString() });
  if (action === "commands" && process) {
    const exitCode = exitCodes[process] ?? 0;
    return new Response(`${JSON.stringify({ type: "exit", exitCode, success: exitCode === 0 })}\n`, { headers: { "content-type": "application/x-ndjson" } });
  }
  if (action === "commands") {
    commands.push(body);
    return answer({ processId: commands.length, pid: 1, command: body.command, startedAt: new Date().toISOString() });
  }
  return answer({ sandbox: one });
}

const { RECIPES } = await import("../apps/agents/flue/src/sandboxes/images/recipe.ts");
const { boatSize, findBoatImage, makeImage } = await import("../apps/agents/flue/src/sandboxes/providers/boat-images.ts");

const recipe = {
  kind: "desktop", name: "mate-desktop", cpus: 2, memoryMb: 4096, check: "true",
  steps: [{ name: "one", user: "root", run: "echo 1", files: [{ path: "/tmp/a", content: "a" }] }, { name: "two", user: "user", run: "echo 2" }],
};

describe("the recipes", () => {
  for (const { kind, steps, check } of Object.values(RECIPES)) {
    for (const [name, run] of [...steps.map((step) => [step.name, step.run]), ["check", check]]) {
      test(`${kind}: ${name} is a command bash can read`, () => {
        const { status, stderr } = spawnSync("bash", ["-n", "-c", run], { encoding: "utf8" });
        expect(stderr).toBe("");
        expect(status).toBe(0);
      });
    }
  }
});

describe("an image on Boat", () => {
  test("is a stopped machine with nothing of the account's on it, and takes the old one's place", async () => {
    machines.set("bx_old", machine("bx_old", { state: "archived", labels: { "casuro-image": "mate-desktop" } }));
    machines.set("bx_mate", machine("bx_mate", { labels: { casuro: "desktop" } }));
    expect(await makeImage(recipe)).toEqual({ image: "mate-desktop", build: "bx_new" });
    const made = machines.get("bx_new");
    expect(made).toMatchObject({ state: "archived", labels: { "casuro-image": "mate-desktop" }, made: { noEnv: true, type: "small" } });
    expect(commands.map((c) => [c.command, c.user])).toEqual([["echo 1", "root"], ["echo 2", undefined], ["true", undefined]]);
    expect([...machines.keys()].sort()).toEqual(["bx_mate", "bx_new"]);
    expect((await findBoatImage("mate-desktop")).id).toBe("bx_new");
  });

  test("that fails to build is deleted, and the old one stays", async () => {
    machines.set("bx_old", machine("bx_old", { state: "archived", labels: { "casuro-image": "mate-desktop" } }));
    exitCodes[2] = 1;
    await expect(makeImage(recipe)).rejects.toThrow('"two" failed: exit status 1');
    expect([...machines.keys()]).toEqual(["bx_old"]);
  });

  test("whose disk Boat has deleted is no image", async () => {
    machines.set("bx_1", machine("bx_1", { state: "archived", labels: { "casuro-image": "mate-desktop" }, dataExpiredAt: new Date().toISOString() }));
    expect(await findBoatImage("mate-desktop")).toBeNull();
  });

  test("gets the smallest size that is enough", () => {
    expect([boatSize(2, 4096), boatSize(4, 8192), boatSize(2, 8192), boatSize(16, 8192)]).toEqual(["small", "default", "default", "xlarge"]);
  });
});

test("the recipes load in the built server, where they run from dist/ beside template-app", async () => {
  const root = mkdtempSync(join(tmpdir(), "flue-built-"));
  try {
    const flue = resolve(import.meta.dir, "../apps/agents/flue");
    symlinkSync(join(flue, "template-app"), join(root, "template-app"));
    // Vite's ?raw, which Bun does not know.
    const raw = {
      name: "raw",
      setup(build) {
        build.onResolve({ filter: /\?raw$/ }, ({ path, importer }) => ({ path: resolve(dirname(importer), path.slice(0, -4)), namespace: "raw" }));
        build.onLoad({ filter: /./, namespace: "raw" }, async ({ path }) => ({ contents: await Bun.file(path).text(), loader: "text" }));
      },
    };
    const entrypoints = [join(flue, "src/sandboxes/images/recipe.ts")];
    const built = await Bun.build({ entrypoints, outdir: join(root, "dist"), target: "node", plugins: [raw] });
    expect(built.success).toBe(true);
    const { status, stderr } = spawnSync("node", [join(root, "dist/recipe.js")], { cwd: root, encoding: "utf8" });
    expect(stderr).toBe("");
    expect(status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
