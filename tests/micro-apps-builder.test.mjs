import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addSecretToManifest,
  addWebhookToManifest,
  webhooksFrom,
  neededSecretsFrom,
  appSandboxOptions,
  builderModelSettings,
  coAuthorTrailer,
  commitCoAuthor,
  ensurePreview,
  pictureFileName,
  previewDotenv,
  turnCommitMessage,
  writePreviewEnv,
} from "../apps/agents/flue/src/sandboxes/app-project.ts";
import { flyBuildCommand, redact, releaseImage, releaseLog, runRelease } from "../apps/agents/flue/src/sandboxes/app-release.ts";
import { PLATFORM_FILE_VERSIONS, platformFilesProblem } from "../apps/agents/flue/src/sandboxes/platform-files.ts";

// The app builder's and the release job's pure parts:
// commit messages, what reaches .env.local, redaction, and the
// release's order of steps with a fake sandbox and a fake platform.

describe("pictures", () => {
  test("a picture's file is named after what it shows, and never collides", () => {
    expect(pictureFileName("A warm, flat illustration of a lunch table!", "image/png", "ab12cd")).toBe(
      "a-warm-flat-illustration-ab12cd.png",
    );
    expect(pictureFileName("???", "image/jpeg", "ab12cd")).toBe("picture-ab12cd.jpg");
    expect(pictureFileName("logo", "image/webp", "ab12cd")).toBe("logo-ab12cd.webp");
    expect(pictureFileName("logo", "image/png")).not.toBe(pictureFileName("logo", "image/png"));
  });
});

describe("turn commits", () => {
  test("subject from the request, what was done, and the asker as co-author", () => {
    const message = turnCommitMessage({
      asked: "Add a waitlist\n with an email field",
      done: "Added the signups table and the form.",
      coAuthor: { name: "Ada Lovelace", email: "ada@example.com" },
    });
    expect(message).toBe(
      "Add a waitlist with an email field\n\nDone: Added the signups table and the form.\n\nCo-Authored-By: Ada Lovelace <ada@example.com>\n",
    );
  });

  test("a long request is cut in the subject and kept whole in the body", () => {
    const asked = "x".repeat(100);
    const [subject, body] = turnCommitMessage({ asked }).split("\n\n");
    expect(subject.length).toBe(72);
    expect(body).toBe(`Asked: ${asked}\n`);
  });

  test("no trailer without a usable email; nothing can break out of it", () => {
    expect(coAuthorTrailer(null)).toBeNull();
    expect(coAuthorTrailer({ name: "Someone" })).toBeNull();
    expect(coAuthorTrailer({ email: "not an email" })).toBeNull();
    expect(coAuthorTrailer({ email: "bo@example.com" })).toBe("Co-Authored-By: bo <bo@example.com>");
    expect(coAuthorTrailer({ name: "Eve\nSigned-off-by: x <y>", email: "eve@example.com" })).toBe(
      "Co-Authored-By: Eve Signed-off-by: x y <eve@example.com>",
    );
    expect(turnCommitMessage({ asked: "" })).toBe("Builder turn\n");
  });
});

describe(".env.local", () => {
  test("written from the preview space only", () => {
    const text = previewDotenv({
      CASURO_SPACE: "preview",
      DATABASE_URL: "postgres://u:p@host/db?sslmode=require",
      CASURO_DEV_VISITOR: '{"id":"1","email":"a@b.c","name":null,"role":"admin"}',
      PRICE: "$5",
    });
    expect(text).toContain('CASURO_SPACE="preview"');
    expect(text).toContain(`CASURO_DEV_VISITOR='{"id":"1","email":"a@b.c","name":null,"role":"admin"}'`);
    expect(text).toContain('PRICE="\\$5"');
    expect(() => previewDotenv({ CASURO_SPACE: "live", DATABASE_URL: "postgres://live" })).toThrow(/not the preview/);
    expect(() => previewDotenv({ DATABASE_URL: "postgres://unknown" })).toThrow(/not the preview/);
    expect(() => previewDotenv({ CASURO_SPACE: "preview", "BAD NAME": "x" })).toThrow(/Invalid variable name/);
  });

  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  async function writeWith(value, rules = [], { headerRules = true, passes = {} } = {}) {
    process.env.CONVEX_URL = "https://example.convex.cloud";
    process.env.FLUE_AGENT_SECRET = "test-secret";
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url: String(url), body });
      const answer = body.path === "microApps/builder:previewNetwork" ? rules : body.path === "microApps/builder:previewKeyPasses" ? passes : value;
      return new Response(JSON.stringify({ status: "success", value: answer, logLines: [] }), {
        headers: { "Content-Type": "application/json" },
      });
    };
    const writes = [];
    const networks = [];
    const sandbox = {
      sandboxId: `sbx-${Math.random()}`,
      ...(headerRules ? { setHeaderRules: async (given) => void networks.push(given) } : {}),
      files: {
        read: async () => {
          throw new Error("missing");
        },
        write: async (path, data) => {
          writes.push({ path, data });
        },
      },
    };
    let error = null;
    await writePreviewEnv(sandbox, "session1").catch((e) => {
      error = e;
    });
    return { calls, writes, error, networks };
  }

  test("the sandbox file receives the previewEnv values and nothing else", async () => {
    const { calls, writes, error } = await writeWith({ CASURO_SPACE: "preview", DATABASE_URL: "postgres://u:p@preview/db" });
    expect(error).toBeNull();
    expect(calls[0].url).toContain("/api/action");
    expect(calls[0].body.path).toBe("microApps/builder:previewEnv");
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe("/home/user/app/.env.local");
    expect(writes[0].data).toContain('DATABASE_URL="postgres://u:p@preview/db"');
  });

  test("the sandbox's network rules carry each key to its host; all other traffic stays open", async () => {
    const rules = [{ host: "api.stripe.com", headers: { Authorization: "Bearer sk_test_1" } }];
    const { calls, networks, error } = await writeWith({ CASURO_SPACE: "preview" }, rules);
    expect(error).toBeNull();
    expect(calls.map((c) => c.body.path)).toEqual(["microApps/builder:previewEnv", "microApps/builder:previewNetwork", "microApps/builder:previewKeyPasses"]);
    expect(networks).toHaveLength(1);
    expect(networks[0]).toEqual(rules);
  });

  test("where the provider adds no headers, the sandbox gets a pass and never the key", async () => {
    const rules = [{ host: "api.stripe.com", headers: { Authorization: "Bearer sk_test_1" } }];
    const env = { CASURO_SPACE: "preview", STRIPE_KEY: "casuro-preview-placeholder-STRIPE_KEY" };
    const passes = { STRIPE_KEY: "casuro-relay:pass" };
    const { writes, error } = await writeWith(env, rules, { headerRules: false, passes });
    expect(error).toBeNull();
    expect(writes[0].data).toContain('STRIPE_KEY="casuro-relay:pass"');
    expect(JSON.stringify(writes)).not.toContain("sk_test_1");
    // With header rules the placeholder stays.
    expect((await writeWith(env, rules, { passes })).writes[0].data).toContain("casuro-preview-placeholder-STRIPE_KEY");
  });

  test("a live set is never written", async () => {
    const { writes, error } = await writeWith({ CASURO_SPACE: "live", DATABASE_URL: "postgres://u:p@live/db" });
    expect(error?.message).toMatch(/not the preview/);
    expect(writes).toHaveLength(0);
  });
});

describe("casuro.json secrets", () => {
  test("adds, updates, and refuses the platform's names", () => {
    const first = JSON.parse(addSecretToManifest(null, { name: "STRIPE_KEY", description: "Stripe test key" }, "shop"));
    expect(first).toEqual({ name: "shop", secrets: [{ name: "STRIPE_KEY", description: "Stripe test key" }] });
    const again = JSON.parse(
      addSecretToManifest(JSON.stringify(first), { name: "STRIPE_KEY", description: "Stripe\nsecret key" }),
    );
    expect(again.secrets).toEqual([{ name: "STRIPE_KEY", description: "Stripe secret key" }]);
    expect(() => addSecretToManifest(null, { name: "DATABASE_URL", description: "x" })).toThrow(/platform/);
    expect(() => addSecretToManifest(null, { name: "CASURO_ANYTHING", description: "x" })).toThrow(/platform/);
    expect(() => addSecretToManifest(null, { name: "lower", description: "x" })).toThrow(/not a valid/);
  });
});

describe("casuro.json webhooks", () => {
  test("are read valid, each once, at most ten, and a missing or malformed file declares none", () => {
    expect(webhooksFrom(null)).toEqual([]);
    expect(webhooksFrom("not json")).toEqual([]);
    expect(webhooksFrom('{"name":"x"}')).toEqual([]);
    expect(webhooksFrom('{"webhooks":"/api/x"}')).toEqual([]);
    const many = Array.from({ length: 12 }, (_, i) => `/api/h${i}`);
    expect(
      webhooksFrom(
        JSON.stringify({
          webhooks: ["/api/webhooks/ashby", "/api/webhooks/ashby", "/admin", "/api/x/", "/api/../x", "/api//x", "/api/x?y=1", "/api/.env", 3, `/api/${"x".repeat(120)}`, ...many],
        }),
      ),
    ).toEqual(["/api/webhooks/ashby", ...many.slice(0, 9)]);
  });

  test("are added once, beside what is there, and a bad path is refused", () => {
    const first = JSON.parse(addWebhookToManifest(null, "/api/webhooks/ashby", "board"));
    expect(first).toEqual({ name: "board", webhooks: ["/api/webhooks/ashby"] });
    const withSecret = JSON.parse(addSecretToManifest(JSON.stringify(first), { name: "ASHBY_WEBHOOK_SECRET", description: "From Ashby" }));
    const again = JSON.parse(addWebhookToManifest(JSON.stringify(withSecret), "/api/webhooks/ashby"));
    expect(again).toEqual({ name: "board", webhooks: ["/api/webhooks/ashby"], secrets: [{ name: "ASHBY_WEBHOOK_SECRET", description: "From Ashby" }] });
    expect(() => addWebhookToManifest(null, "/webhooks/ashby")).toThrow(/under \/api\//);
    expect(() => addWebhookToManifest(null, "/api/x?y=1")).toThrow();
    const full = JSON.stringify({ name: "x", webhooks: Array.from({ length: 10 }, (_, i) => `/api/h${i}`) });
    expect(() => addWebhookToManifest(full, "/api/one-more")).toThrow(/at most 10/);
    expect(() => addWebhookToManifest("[]", "/api/x")).toThrow(/not an object/);
  });
});

describe("redaction", () => {
  test("connection strings, tokens and presigned queries", () => {
    const text = [
      "connect postgres://app_owner:s3cr3tPass@ep-1.neon.tech/db?sslmode=require failed",
      "token FlyV1 fm2_abcdef,fm2_ghi",
      "GET https://r2.example/_platform/repos/a.bundle?X-Amz-Signature=deadbeef&X-Amz-Credential=AK/123",
    ].join("\n");
    const out = redact(text);
    expect(out).not.toContain("s3cr3tPass");
    expect(out).not.toContain("app_owner");
    expect(out).toContain("postgres://[redacted]@ep-1.neon.tech/db");
    expect(out).not.toContain("fm2_abcdef");
    expect(out).not.toContain("deadbeef");
    expect(out).not.toContain("AK/123");
  });

  test("known values are removed wherever they appear", () => {
    expect(redact("the token is plain-token-value here", ["plain-token-value"])).toBe("the token is [redacted] here");
  });
});

// ---------------------------------------------------------------------------
// The release job

const CONTEXT = {
  appId: "app1",
  number: 3,
  commit: "a".repeat(40),
  tag: "release-3",
  flyApp: "casuro-app-waitlist",
  deployToken: "FlyV1 fm2_secrettoken",
  repoGetUrl: "https://bucket.example/_platform/repos/app1.bundle?X-Amz-Signature=presignedsecret",
  live: { databaseUrl: "postgres://owner:livepass@live.neon.tech/db" },
  scratchDatabaseUrl: "postgres://owner:scratchpass@scratch.neon.tech/db",
};

// What the platform-files step prints for the starter as it is now, and
// for a checkout whose files were changed or added to.
const STARTER_DIR = join(import.meta.dir, "../apps/agents/flue/template-app");
function platformFilesOutput({ changed = [], extra = [] } = {}) {
  const lines = Object.keys(PLATFORM_FILE_VERSIONS).map((file) => {
    const hash = changed.includes(file)
      ? "0".repeat(64)
      : createHash("sha256").update(readFileSync(join(STARTER_DIR, file))).digest("hex");
    return `${hash}  ${file}`;
  });
  return [...lines, ...extra.map((file) => `EXTRA  ${file}`)].join("\n");
}

// `hold` names steps (and "create:deploy") that wait until `let go` of, so a
// test can choose which side of a release gets where first.
function fakes({ failOn, contextError, failCreate, platformFiles, hold = [] } = {}) {
  const gates = Object.fromEntries(
    hold.map((name) => {
      const gate = {};
      gate.reached = new Promise((resolve) => (gate.arrive = resolve));
      gate.open = new Promise((resolve) => (gate.release = resolve));
      return [name, gate];
    }),
  );
  const waitAt = async (name) => {
    gates[name]?.arrive();
    await gates[name]?.open;
  };
  const events = [];
  const reports = [];
  const logs = [];
  const commands = { code: [], deploy: [] };
  const writes = { code: [], deploy: [] };
  const killed = { code: 0, deploy: 0 };
  const created = [];
  const makeSandbox = (role) => ({
    async run(command, options = {}) {
      commands[role].push({ command, envs: options.envs ?? {} });
      let label = "other";
      if (command.includes("sha256sum")) label = "platform files";
      else if (command.includes("git fetch")) label = role === "code" ? "checkout" : "checkout:deploy";
      else if (command.includes(" tag ")) label = "tag";
      else if (command.includes("bun install")) label = "install";
      else if (command.includes("tsc --noEmit")) label = "types";
      else if (command.includes("db:migrate")) {
        label = options.envs?.DATABASE_URL === CONTEXT.scratchDatabaseUrl ? "migrate:scratch" : "migrate:live";
      } else if (command.includes("install.sh")) label = "flyctl";
      else if (command.includes(" deploy ")) label = "build";
      events.push(label);
      await waitAt(label);
      options.onOutput?.(`output of ${label}\n`);
      if (failOn === label) {
        return { exitCode: 1, stdout: "", stderr: `error connecting to ${options.envs?.DATABASE_URL ?? "x"}` };
      }
      if (label === "platform files") return { exitCode: 0, stdout: platformFiles ?? platformFilesOutput(), stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    },
    async writeFile(path, data) {
      writes[role].push({ path, data });
      events.push(`write:${role}:${path}`);
    },
    async kill() {
      killed[role] += 1;
      events.push(`kill:${role}`);
    },
  });
  const deps = {
    async releaseContext() {
      events.push("context");
      if (contextError) throw new Error(contextError);
      return CONTEXT;
    },
    async reportRelease(_id, report) {
      events.push(`report:${report.step}`);
      reports.push(report);
    },
    async createSandbox(role) {
      events.push(`sandbox:${role}`);
      await waitAt(`create:${role}`);
      if (failCreate === role) throw new Error(`could not create the ${role} sandbox`);
      created.push(role);
      return makeSandbox(role);
    },
    async download() {
      events.push("download");
      return new Uint8Array([1, 2, 3]);
    },
    dockerfile: () => "FROM casuro\n",
    now: () => 1_700_000_000_000,
    log: (line) => logs.push(line),
  };
  return { gates, deps, events, reports, logs, commands, writes, killed, created };
}

// Everything that can run without a held step has run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// Every sandbox made was killed exactly once.
function expectAllKilled(f) {
  for (const role of ["code", "deploy"]) expect(f.killed[role]).toBe(f.created.includes(role) ? 1 : 0);
}

// The deploy sandbox runs git and flyctl and nothing else: no npm, no npx,
// no node, no script from the repository.
function expectNoRepositoryCodeInDeploy(f) {
  for (const { command } of f.commands.deploy) {
    expect(command).not.toMatch(/\b(npm|npx|node|bun|yarn|pnpm|make)\b/);
    expect(command).not.toMatch(/(^|\s)\.\//);
    expect(command.startsWith("git init") || command.includes("install.sh") || command.startsWith("/home/user/.fly/bin/flyctl deploy ")).toBe(true);
  }
}

// The deploy token never reaches the code sandbox: not in a command, an
// environment, or a file written to it.
function expectTokenNotInCode(f) {
  for (const { command, envs } of f.commands.code) {
    expect(command).not.toContain(CONTEXT.deployToken);
    expect(command).not.toContain("fm2_secrettoken");
    expect(Object.keys(envs)).not.toContain("FLY_API_TOKEN");
    for (const value of Object.values(envs)) expect(value).not.toContain("fm2_secrettoken");
  }
  for (const { data } of f.writes.code) {
    if (typeof data === "string") expect(data).not.toContain("fm2_secrettoken");
  }
}

// The database addresses never reach the deploy sandbox.
function expectNoDatabaseInDeploy(f) {
  for (const { command, envs } of f.commands.deploy) {
    for (const secret of ["livepass", "scratchpass"]) {
      expect(command).not.toContain(secret);
      for (const value of Object.values(envs)) expect(value).not.toContain(secret);
    }
    expect(Object.keys(envs)).not.toContain("DATABASE_URL");
  }
}

describe("release job", () => {
  test("the starter's own security files are on the list a release accepts", () => {
    expect(platformFilesProblem(platformFilesOutput())).toBeNull();
  });

  test("an app whose security files were changed, removed or added to is refused before anything runs", async () => {
    for (const platformFiles of [
      platformFilesOutput({ changed: ["src/proxy.ts"] }),
      platformFilesOutput({ extra: ["src/middleware.ts"] }),
      platformFilesOutput().replace(/^\S+(\s+src\/casuro\/signature\.ts)$/m, "MISSING$1"),
    ]) {
      const f = fakes({ platformFiles });
      await runRelease("rel1", f.deps);
      expect(f.reports[0].step).toBe("failed");
      expect(f.reports[0].error).toContain("an app may not change them");
      // Nothing was installed, migrated, built or deployed.
      for (const step of ["tag", "install", "migrate:scratch", "build", "migrate:live"]) expect(f.events).not.toContain(step);
      expect(f.commands.deploy).toEqual([]);
    }
    expect(platformFilesProblem(platformFilesOutput({ changed: ["src/proxy.ts"] }))).toContain("src/proxy.ts was changed");
    expect(platformFilesProblem(platformFilesOutput({ extra: ["middleware.ts"] }))).toContain("middleware.ts must not exist");
  });

  test("each side in its order, and live only after both", async () => {
    const f = fakes();
    await runRelease("rel1", f.deps);
    const only = (names) => f.events.filter((e) => names.includes(e));
    const code = ["checkout", "platform files", "tag", "install", "migrate:scratch", "types"];
    const deploy = ["platform files", "checkout:deploy", "write:deploy:/home/user/app/Dockerfile", "write:deploy:/home/user/release/fly.toml", "flyctl", "build"];
    expect(only(code)).toEqual(code);
    expect(only(deploy)).toEqual(deploy);
    expect(f.events.slice(-5, -2)).toEqual(["report:built", "migrate:live", "report:migrated"]);
    for (const step of [...code, ...deploy]) expect(f.events.indexOf(step)).toBeLessThan(f.events.indexOf("report:built"));
    expect(f.events.slice(-2).sort()).toEqual(["kill:code", "kill:deploy"]);
    expect(f.reports).toEqual([
      { step: "built", image: "registry.fly.io/casuro-app-waitlist:release-3" },
      { step: "migrated", image: "registry.fly.io/casuro-app-waitlist:release-3", restorePoint: 1_700_000_000_000 },
    ]);
    expectAllKilled(f);
  });

  test("the install runs no install scripts", async () => {
    const f = fakes();
    await runRelease("rel1", f.deps);
    const install = f.commands.code.find((c) => c.command.includes("bun install"));
    expect(install.command).toContain("--frozen-lockfile --ignore-scripts");
  });

  test("the install refuses an app with no lockfile, before it reaches Bun", async () => {
    const f = fakes();
    await runRelease("rel1", f.deps);
    const { command } = f.commands.code.find((c) => c.command.includes("bun install"));
    const dir = mkdtempSync(join(tmpdir(), "release-install-"));
    try {
      // A stand-in for Bun, which would install anything here and exit 0.
      writeFileSync(join(dir, "bun"), "#!/bin/sh\necho ran-bun\n", { mode: 0o755 });
      const run = () => spawnSync("bash", ["-c", command], { cwd: dir, encoding: "utf8", env: { PATH: `${dir}:/usr/bin:/bin` } });
      expect(run()).toMatchObject({ status: 1 });
      expect(run().stdout).not.toContain("ran-bun");
      expect(run().stdout).toContain("No bun.lock");
      for (const lock of ["package-lock.json", "bun.lock"]) {
        writeFileSync(join(dir, lock), "{}");
        expect(run()).toMatchObject({ status: 0 });
        rmSync(join(dir, lock));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the image is built beside the install, migrations and type check, not after them", async () => {
    const f = fakes({ hold: ["install", "build"] });
    const running = runRelease("rel1", f.deps);
    await Promise.all([f.gates.install.reached, f.gates.build.reached]);
    expect(f.reports).toEqual([]);
    f.gates.build.release();
    await settle();
    // An image alone is not a release that passed.
    expect(f.reports).toEqual([]);
    expect(f.events).not.toContain("migrate:live");
    f.gates.install.release();
    await running;
    expect(f.reports.map((r) => r.step)).toEqual(["built", "migrated"]);
    expectAllKilled(f);
  });

  test("the types are checked once, without a database address, and the image is built with Mates' Dockerfile", async () => {
    const f = fakes();
    await runRelease("rel1", f.deps);
    const types = f.commands.code.filter((c) => c.command.includes("tsc --noEmit"));
    expect(types).toHaveLength(1);
    expect(types[0].envs).toEqual({});
    expect(f.writes.deploy).toContainEqual({ path: "/home/user/app/Dockerfile", data: "FROM casuro\n" });
    // The app's own goes first: a link there would be written through.
    expect(f.commands.deploy.find((c) => c.command.includes("git fetch")).command).toEndWith("&& rm -rf Dockerfile");
    const dockerfile = readFileSync(join(STARTER_DIR, "Dockerfile"), "utf8");
    expect(dockerfile).toContain("CASURO_TYPES_CHECKED=1 bun run build");
  });

  test("repository code runs only in the code sandbox, the deploy token only in the deploy sandbox", async () => {
    const f = fakes();
    await runRelease("rel1", f.deps);
    expect(f.commands.code.map((c) => c.command).some((c) => c.includes("db:migrate"))).toBe(true);
    expect(f.commands.code.some((c) => c.command.includes("flyctl"))).toBe(false);
    expectNoRepositoryCodeInDeploy(f);
    expectTokenNotInCode(f);
    expectNoDatabaseInDeploy(f);
    expect(f.commands.deploy.find((c) => c.command.includes(" deploy ")).envs).toEqual({ FLY_API_TOKEN: CONTEXT.deployToken });
  });

  test("secrets reach commands only as environment variables, and no log carries one", async () => {
    const f = fakes();
    await runRelease("rel1", f.deps);
    for (const { command } of [...f.commands.code, ...f.commands.deploy]) {
      for (const secret of ["fm2_secrettoken", "livepass", "scratchpass", "presignedsecret"]) expect(command).not.toContain(secret);
    }
    for (const line of f.logs) {
      expect(line).not.toContain("livepass");
      expect(line).not.toContain("fm2_secrettoken");
    }
  });

  test("a scratch migration failure ends the release while its image still builds: nothing left, live untouched", async () => {
    // The build is never let go of: only its sandbox's death would end it.
    const f = fakes({ failOn: "migrate:scratch", hold: ["build", "migrate:scratch"] });
    const running = runRelease("rel1", f.deps);
    await Promise.all([f.gates.build.reached, f.gates["migrate:scratch"].reached]);
    f.gates["migrate:scratch"].release();
    await running;
    expect(f.events).not.toContain("migrate:live");
    expect(f.events.slice(-3, -1).sort()).toEqual(["kill:code", "kill:deploy"]);
    expect(f.events.at(-1)).toBe("report:failed");
    expect(f.reports).toHaveLength(1);
    expect(f.reports[0].image).toBeUndefined();
    expect(f.reports[0].step).toBe("failed");
    expect(f.reports[0].error).toContain("migrations on a scratch copy of live failed");
    expect(f.reports[0].error).not.toContain("scratchpass");
    expectAllKilled(f);
  });

  test("a live migration failure carries the image and the restore point", async () => {
    const f = fakes({ failOn: "migrate:live" });
    await runRelease("rel1", f.deps);
    const failed = f.reports.at(-1);
    expect(failed.step).toBe("failed");
    expect(failed.image).toBe(releaseImage(CONTEXT.flyApp, CONTEXT.tag));
    expect(failed.restorePoint).toBe(1_700_000_000_000);
    expect(failed.error).not.toContain("livepass");
    expectAllKilled(f);
  });

  test("a build failure is reported without an image, and both sandboxes are killed", async () => {
    const f = fakes({ failOn: "build" });
    await runRelease("rel1", f.deps);
    expect(f.reports.map((r) => r.step)).toEqual(["failed"]);
    expect(f.reports[0].image).toBeUndefined();
    expect(f.reports[0].error).not.toContain("fm2_secrettoken");
    expect(f.created).toEqual(["code", "deploy"]);
    expectAllKilled(f);
  });

  test.concurrent("a build failure ends the release while the install still runs", async () => {
    const f = fakes({ failOn: "build", hold: ["install"] });
    await runRelease("rel1", f.deps);
    expect(f.reports.map((r) => r.step)).toEqual(["failed"]);
    expect(f.reports[0].error).toContain("build and push the image failed");
    for (const step of ["migrate:scratch", "types", "migrate:live"]) expect(f.events).not.toContain(step);
    expectAllKilled(f);
    // What the killed side does afterwards starts nothing and says nothing.
    const [events, logs] = [f.events.length, f.logs.length];
    f.gates.install.release();
    await settle();
    expect([f.events.length, f.logs.length, f.reports.length]).toEqual([events, logs, 1]);
  });

  // The image build of each try: "silent" never prints or ends until it is
  // killed, "talking" prints for longer than the silence allowed, then ends.
  function withBuilds(f, tries, stallMs = 40) {
    const ran = [];
    let stop = () => undefined;
    const createSandbox = f.deps.createSandbox;
    f.deps.stallMs = stallMs;
    f.deps.createSandbox = async (role) => {
      const box = await createSandbox(role);
      if (role !== "deploy") return box;
      return {
        ...box,
        async run(command, options = {}) {
          if (command.startsWith("pkill")) {
            ran.push(command);
            stop();
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          if (!command.includes("flyctl deploy")) return box.run(command, options);
          const kind = tries[ran.filter((r) => r === "build").length];
          ran.push("build");
          options.onOutput?.("Building image with Depot\n");
          if (kind === "silent") {
            await new Promise((resolve) => (stop = resolve));
            options.onOutput?.("Killed\n");
            return { exitCode: 137, stdout: "", stderr: "" };
          }
          for (let i = 0; kind === "talking" && i < 6; i++) {
            await new Promise((resolve) => setTimeout(resolve, stallMs / 2));
            options.onOutput?.(`#${i} DONE\n`);
          }
          if (kind === "quiet") await new Promise((resolve) => setTimeout(resolve, stallMs * 3));
          return box.run(command, options);
        },
      };
    };
    return ran;
  }
  const KILL = "pkill -KILL -x flyctl || true";

  // Each has fakes of its own and mostly waits, so they wait side by side.
  test.concurrent("an image build that falls silent is stopped and started again, and the release goes live", async () => {
    const f = fakes();
    const ran = withBuilds(f, ["silent", "talking"]);
    await runRelease("rel1", f.deps);
    expect(ran).toEqual(["build", KILL, "build"]);
    expect(f.reports.map((r) => r.step)).toEqual(["built", "migrated"]);
    expect(f.logs.filter((l) => l.includes("trying again"))).toHaveLength(1);
    expectAllKilled(f);
  });

  test.concurrent("a build that keeps printing is never stopped, however long it takes", async () => {
    const f = fakes();
    const ran = withBuilds(f, ["talking"]);
    await runRelease("rel1", f.deps);
    expect(ran).toEqual(["build"]);
    expect(f.reports.map((r) => r.step)).toEqual(["built", "migrated"]);
  });

  test.concurrent("the third try is left to end by itself, so a slow quiet build still can", async () => {
    const f = fakes();
    const ran = withBuilds(f, ["silent", "silent", "quiet"]);
    await runRelease("rel1", f.deps);
    expect(ran).toEqual(["build", KILL, "build", KILL, "build"]);
    expect(f.reports.map((r) => r.step)).toEqual(["built", "migrated"]);
  });

  test.concurrent("a release that failed elsewhere does not start a silent build again", async () => {
    const f = fakes({ failOn: "types" });
    const ran = withBuilds(f, ["silent", "talking"]);
    await runRelease("rel1", f.deps);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(ran).toEqual(["build"]);
    expect(f.reports.map((r) => r.step)).toEqual(["failed"]);
    expectAllKilled(f);
  });

  test.concurrent("a type error fails the release though the image was built", async () => {
    const f = fakes({ failOn: "types", hold: ["types"] });
    const running = runRelease("rel1", f.deps);
    await f.gates.types.reached;
    await settle();
    expect(f.events).toContain("build");
    f.gates.types.release();
    await running;
    expect(f.reports.map((r) => r.step)).toEqual(["failed"]);
    expect(f.reports[0].error).toContain("check the types failed");
    expect(f.reports[0].image).toBeUndefined();
    expect(f.events).not.toContain("migrate:live");
    expectAllKilled(f);
  });

  test.concurrent("a sandbox still being made when the release fails is killed once it exists", async () => {
    const f = fakes({ failOn: "install", hold: ["create:deploy"] });
    const running = runRelease("rel1", f.deps);
    await f.gates["create:deploy"].reached;
    await settle();
    expect(f.killed).toEqual({ code: 1, deploy: 0 });
    f.gates["create:deploy"].release();
    await running;
    expect(f.killed).toEqual({ code: 1, deploy: 1 });
    expect(f.commands.deploy).toEqual([]);
    expect(f.reports.map((r) => r.step)).toEqual(["failed"]);
  });

  test.concurrent("both sides failing is one failure, the first", async () => {
    const f = fakes({ failCreate: "deploy", failOn: "checkout", hold: ["checkout", "create:deploy"] });
    const running = runRelease("rel1", f.deps);
    await f.gates.checkout.reached;
    f.gates["create:deploy"].release();
    await settle();
    f.gates.checkout.release();
    await running;
    expect(f.reports).toHaveLength(1);
    expect(f.reports[0].error).toContain("could not create the deploy sandbox");
    expectAllKilled(f);
  });

  for (const failOn of ["checkout", "types", "tag", "install", "checkout:deploy", "flyctl"]) {
    test(`a failure at ${failOn} is reported and every sandbox made is killed`, async () => {
      const f = fakes({ failOn });
      await runRelease("rel1", f.deps);
      expect(f.reports.map((r) => r.step)).toEqual(["failed"]);
      expectAllKilled(f);
      expectTokenNotInCode(f);
      expectNoRepositoryCodeInDeploy(f);
    });
  }

  test("a deploy sandbox that cannot be made: reported, the code sandbox killed", async () => {
    const f = fakes({ failCreate: "deploy" });
    await runRelease("rel1", f.deps);
    expect(f.reports.map((r) => r.step)).toEqual(["failed"]);
    expect(f.created).toEqual(["code"]);
    expect(f.events).not.toContain("migrate:live");
    expectAllKilled(f);
  });

  test("no context: reported failed, no sandbox made", async () => {
    const f = fakes({ contextError: "release not found" });
    await runRelease("rel1", f.deps);
    expect(f.events).toEqual(["context", "report:failed"]);
    expect(f.reports[0].error).toBe("release not found");
  });

  test("the flyctl command builds and pushes under the release tag", () => {
    const command = flyBuildCommand({ flyApp: "casuro-app-waitlist", tag: "release-3" });
    expect(command).toContain("deploy /home/user/app");
    expect(command).toContain("--app casuro-app-waitlist");
    expect(command).toContain("--build-only");
    expect(command).toContain("--push");
    expect(command).toContain("--remote-only");
    expect(command).toContain("--image-label release-3");
    expect(command).not.toContain("--access-token");
  });
});

// ---------------------------------------------------------------------------
// The builder's preview and model

describe("builder", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("the app sandbox is an app's machine", () => {
    expect(appSandboxOptions(60_000)).toMatchObject({ kind: "app", timeoutMs: 60_000 });
  });

  async function previewWith(headers) {
    process.env.CONVEX_URL = "https://example.convex.cloud";
    process.env.FLUE_AGENT_SECRET = "test-secret";
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ status: "success", value: null, logLines: [] }), {
        headers: { "Content-Type": "application/json" },
      });
    };
    const sandbox = {
      sandboxId: "sbx1",
      expose: async (port) => ({ origin: `https://${port}-sbx1.e2b.app`, headers }),
      commands: { run: async () => ({ exitCode: 0, stdout: "200", stderr: "" }) },
    };
    const url = await ensurePreview(sandbox, "session1");
    return { url, calls };
  }

  test("setPreview receives the headers the sandbox's address asks for", async () => {
    const { url, calls } = await previewWith({ "e2b-traffic-access-token": "tat_123" });
    expect(url).toBe("https://3000-sbx1.e2b.app");
    const set = calls.find((c) => c.body.path === "microApps/builder:setPreview");
    expect(set.body.args[0]).toMatchObject({
      sessionId: "session1",
      sandboxId: "sbx1",
      previewUrl: "https://3000-sbx1.e2b.app",
      trafficHeaders: { "e2b-traffic-access-token": "tat_123" },
    });
  });

  test("model: forAgent's first, then the seed's, then the fallbacks", () => {
    expect(builderModelSettings({ model: "a/x", thinkingLevel: "high" }, { model: "b/y", thinkingLevel: "off" })).toEqual({
      model: "a/x",
      thinkingLevel: "high",
    });
    expect(builderModelSettings({}, { model: "b/y", thinkingLevel: "off" })).toEqual({ model: "b/y", thinkingLevel: "off" });
    expect(builderModelSettings(null, undefined)).toEqual({ model: undefined, thinkingLevel: "low" });
  });

  test("commits credit the sender, then the requester", () => {
    const sender = { name: "Sam", email: "sam@example.com" };
    const creator = { name: "Cy", email: "cy@example.com" };
    expect(commitCoAuthor({ requester: creator }, { sender, requester: creator })).toBe(sender);
    expect(commitCoAuthor({ requester: creator }, {})).toBe(creator);
    expect(commitCoAuthor(null, { requester: creator })).toBe(creator);
    expect(commitCoAuthor(null, null)).toBeNull();
  });

  test("the deploy token's name is the platform's", () => {
    expect(() => addSecretToManifest(null, { name: "FLY_DEPLOY_TOKEN", description: "x" })).toThrow(/platform/);
  });
});

test("the secrets an app needs are read from its casuro.json, each once, never the platform's", () => {
  expect(neededSecretsFrom(null)).toEqual([]);
  expect(neededSecretsFrom("not json")).toEqual([]);
  expect(neededSecretsFrom('{"name":"x"}')).toEqual([]);
  expect(
    neededSecretsFrom(
      JSON.stringify({
        name: "Weather",
        secrets: [
          { name: "WEATHER_API_KEY", description: "Key from\nthe weather service" },
          { name: "WEATHER_API_KEY", description: "again" },
          { name: "DATABASE_URL", description: "platform" },
          { name: "CASURO_THING", description: "platform" },
          { name: "lower", description: "bad name" },
          { name: "MAPS_KEY" },
          "junk",
        ],
      }),
    ),
  ).toEqual([
    { name: "WEATHER_API_KEY", description: "Key from the weather service" },
    { name: "MAPS_KEY", description: "" },
  ]);
});

test("a declared key says where it is sent; one that cannot be routed is refused or kept without its routing", () => {
  const written = JSON.parse(
    addSecretToManifest(null, { name: "STRIPE_KEY", description: "Stripe", host: "api.stripe.com", header: "Authorization", format: "Bearer {key}" }, "shop"),
  );
  expect(written.secrets).toEqual([{ name: "STRIPE_KEY", description: "Stripe", host: "api.stripe.com", header: "Authorization", format: "Bearer {key}" }]);
  for (const host of ["https://api.stripe.com", "*.stripe.com", "api.stripe.com/v1", "API.STRIPE.COM"]) {
    expect(() => addSecretToManifest(null, { name: "K", description: "d", host })).toThrow("host");
  }
  expect(() => addSecretToManifest(null, { name: "K", description: "d", host: "a.example.com", header: "Cookie" })).toThrow("header");
  expect(() => addSecretToManifest(null, { name: "K", description: "d", host: "a.example.com", format: "Bearer" })).toThrow("{key}");

  // A key sent as Basic: one {key:basic}, and never with a {key} beside it.
  const ashby = { name: "ASHBY_API_KEY", description: "Ashby", host: "api.ashbyhq.com", header: "Authorization", format: "Basic {key:basic}" };
  expect(JSON.parse(addSecretToManifest(null, ashby, "board")).secrets).toEqual([ashby]);
  expect(neededSecretsFrom(JSON.stringify({ secrets: [ashby] }))).toEqual([ashby]);
  for (const format of ["Basic {key:basic}{key:basic}", "{key}:{key:basic}", "Basic {key:base64}"]) {
    expect(() => addSecretToManifest(null, { ...ashby, format })).toThrow("{key:basic}");
    expect(neededSecretsFrom(JSON.stringify({ secrets: [{ ...ashby, format }] }))).toEqual([{ name: "ASHBY_API_KEY", description: "Ashby" }]);
  }

  expect(
    neededSecretsFrom(
      JSON.stringify({
        secrets: [
          { name: "A_KEY", description: "a", host: "api.a.com", header: "X-Api-Key" },
          { name: "B_KEY", description: "b", host: "not a host" },
        ],
      }),
    ),
  ).toEqual([
    { name: "A_KEY", description: "a", host: "api.a.com", header: "X-Api-Key" },
    { name: "B_KEY", description: "b" },
  ]);
});

// ---------------------------------------------------------------------------
// What a release prints, kept for its owner to read (releaseLog, and
// runRelease's appendLog).

describe("a release's log", () => {
  const collect = () => {
    const pieces = [];
    const log = releaseLog({
      send: async (seq, text) => void pieces.push({ seq, text }),
      clean: (text) => redact(text, ["s3cr3t-value"]),
    });
    // The lines as printed: each is kept as "<milliseconds>\t<line>".
    const raw = () => pieces.sort((a, b) => a.seq - b.seq).map((p) => p.text).join("");
    return { log, pieces, raw, text: () => plain(raw()) };
  };
  const plain = (kept) => kept.replace(/^\d+\t/gm, "");

  test("every line is kept with the moment it was printed", async () => {
    const pieces = [];
    let clock = 1_000;
    const log = releaseLog({ send: async (seq, text) => void pieces.push({ seq, text }), clean: (t) => t, now: () => clock });
    log.write("one\ntwo\n");
    clock = 2_500;
    log.write("three\n");
    await log.end();
    expect(pieces.map((p) => p.text).join("")).toBe("1000\tone\n1000\ttwo\n2500\tthree\n");
  });

  test("only whole lines leave it, in order, with what is left sent at the end", async () => {
    const { log, pieces, text } = collect();
    log.write("first li");
    log.write("ne\nsecond line\nthir");
    log.write("d, unfinished");
    await log.end();
    expect(text()).toBe("first line\nsecond line\nthird, unfinished\n");
    expect(pieces.map((p) => p.seq)).toEqual(pieces.map((_, i) => i));
  });

  test("a credential split across two chunks of output never gets out", async () => {
    const { log, text } = collect();
    log.write("connecting with s3cr3");
    log.write("t-value to postgres://user:hunter2@db.example.com/app\n");
    await log.end();
    expect(text()).not.toContain("s3cr3t-value");
    expect(text()).not.toContain("hunter2");
    expect(text()).toContain("[redacted]");
  });

  test("two commands printing at once keep their lines, and their credentials, apart", async () => {
    const { log, text } = collect();
    const [install, build] = [log.output(), log.output()];
    install.write("added s3cr3");
    build.write("#5 building\n#6 comp");
    install.write("t-value\n");
    build.write("iled");
    build.end();
    await log.end();
    expect(text()).toBe("#5 building\nadded [redacted]\n#6 compiled\n");
  });

  test("colour codes and redrawn progress lines come out as plain lines", async () => {
    const { log, text } = collect();
    log.write("\u001b[32mok\u001b[0m built\rstep 1\rstep 2\r\ndone\n");
    await log.end();
    expect(text()).toBe("ok built\nstep 1\nstep 2\ndone\n");
  });

  test("a very long log is cut, and says so", async () => {
    const { log, pieces } = collect();
    for (let i = 0; i < 600; i++) log.write(`${"x".repeat(5400)}\n`);
    await log.end();
    expect(pieces.length).toBe(400);
    expect(pieces.at(-1).text).toContain("(the log is cut here)");
  });

  test("a piece that cannot be kept does not stop the release, and without a keeper nothing is kept", async () => {
    const failing = releaseLog({ send: async () => Promise.reject(new Error("down")), clean: (t) => t });
    failing.line("still fine");
    await failing.end();
    const none = releaseLog({ send: undefined, clean: (t) => t });
    none.line("nowhere to go");
    await none.end();
  });

  test("a release keeps each step by name and what its commands printed, credentials out", async () => {
    const f = fakes();
    const kept = [];
    f.deps.appendLog = async (releaseId, seq, text) => void kept.push({ releaseId, seq, text });
    await runRelease("rel1", f.deps);
    const text = kept.sort((a, b) => a.seq - b.seq).map((p) => p.text).join("").replace(/^\d+\t/gm, "");
    expect(kept.every((p) => p.releaseId === "rel1")).toBe(true);
    for (const step of ["> checkout", "> install", "> migrations on a scratch copy of live", "> build and push the image", "> migrations on live", "> start"]) {
      expect(text).toContain(step);
    }
    expect(text).not.toContain(CONTEXT.deployToken);
    expect(text).not.toContain(CONTEXT.live.databaseUrl);
  });

  test("a failed release's log ends with why, without the address it failed on", async () => {
    const f = fakes({ failOn: "migrate:scratch" });
    const kept = [];
    f.deps.appendLog = async (_id, seq, text) => void kept.push({ seq, text });
    await runRelease("rel1", f.deps);
    const text = kept.sort((a, b) => a.seq - b.seq).map((p) => p.text).join("").replace(/^\d+\t/gm, "");
    expect(text).toContain("Failed: migrations on a scratch copy of live failed");
    expect(text).not.toContain(CONTEXT.scratchDatabaseUrl);
  });
});
