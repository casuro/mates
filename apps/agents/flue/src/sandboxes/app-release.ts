import { BUILDER_EMAIL, PRODUCT_NAME } from "../instance";
import { CommandExitError, machines, type Machine } from "./providers";
import { anyApi } from "convex/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { convexClient, glueSecret } from "../glue";
import { platformFilesCommand, platformFilesProblem } from "./platform-files";

// The release job (POST /jobs/micro-app-release): one tagged commit of an app built into one image, migrated, and
// handed back to the platform, which starts the machine itself.
//
// Two sides run at the same time: the app is
// installed, migrated on a scratch branch of the live database and its types
// checked, while its image is built. Only if both pass is the live database
// touched, with a restore point taken just before; the first failure of
// either ends both. An image whose release failed stays in the app's own
// registry under that release's tag, which nothing ever starts. It runs in
// fresh short-lived sandboxes, never the builder's, so nothing a builder turn
// left behind (an .env.local with preview values, an uncommitted file) can
// reach an image.
//
// Two sandboxes, so repository code and the deploy token never meet.
// The code sandbox installs the app
// with install scripts off and runs its migrations; it holds the database
// addresses and nothing else. The deploy sandbox holds the deploy token and
// runs git and flyctl only: it checks the commit out of the same bundle
// (git runs no hook or filter from a repository it fetched) and Fly's remote
// builder builds the image from the starter's current Dockerfile, which
// installs the app's dependencies itself, so no node_modules is needed there.
// Its source comes from the bundle rather than from the code sandbox, whose
// files the app's own scripts could have changed. It runs nothing until the
// app's security files were found to be Casuro's.
//
// The live values this job receives (the deploy token, the database
// addresses) go to commands as environment variables only, never on a
// command line, and every text that leaves the job passes redact() first.

export interface ReleaseContext {
  appId: string;
  number: number;
  commit: string;
  tag: string;
  flyApp: string;
  deployToken: string;
  repoGetUrl: string;
  live: { databaseUrl: string };
  scratchDatabaseUrl: string;
}

export type ReleaseReport =
  | { step: "built"; image: string }
  | { step: "migrated"; image: string; restorePoint: number }
  | { step: "failed"; error: string; image?: string; restorePoint?: number };

export interface ReleaseSandbox {
  run(
    command: string,
    options?: {
      cwd?: string;
      envs?: Record<string, string>;
      timeoutMs?: number;
      /** Called with the command's output as it comes, both streams. */
      onOutput?: (text: string) => void;
    },
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  writeFile(path: string, data: string | Uint8Array): Promise<void>;
  kill(): Promise<void>;
}

export type ReleaseSandboxRole = "code" | "deploy";

export interface ReleaseDeps {
  releaseContext(releaseId: string): Promise<ReleaseContext>;
  reportRelease(releaseId: string, report: ReleaseReport): Promise<void>;
  /**
   * A fresh sandbox: "code" runs the app's code and gets the database
   * addresses, "deploy" gets the deploy token and runs only flyctl.
   */
  createSandbox(role: ReleaseSandboxRole): Promise<ReleaseSandbox>;
  download(url: string): Promise<Uint8Array>;
  /** The Dockerfile every app's image is built with: the starter's. */
  dockerfile(): string;
  now(): number;
  log(line: string): void;
  /**
   * Keep the next piece of what the release printed, for its owner to
   * read while it runs and after (microAppReleaseLogs). Left out, nothing
   * is kept.
   */
  appendLog?(releaseId: string, seq: number, text: string): Promise<void>;
  /** For tests: STALL_MS when left out. */
  stallMs?: number;
}

export const RELEASE_DIR = "/home/user/app";
const FLY_CONFIG = "/home/user/release/fly.toml";
const FLYCTL = "/home/user/.fly/bin/flyctl";
const BUNDLE = "/home/user/repo.bundle";

// ---------------------------------------------------------------------------
// Redaction

// Any URL that carries a user and a password (postgres://user:pass@host/db).
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi;
// Fly tokens ("FlyV1 fm2_...") and presigned query strings.
const FLY_TOKEN = /\bFlyV1\s+\S+/g;
const SIGNED_QUERY = /([?&](?:X-Amz-[A-Za-z-]+|Signature|token)=)[^&\s"']+/g;

/**
 * Text with every credential taken out: the known values passed in (the
 * deploy token, the database addresses, the presigned URL), and anything
 * shaped like a connection string or a token whatever it is.
 */
export function redact(text: string, secrets: (string | null | undefined)[] = []): string {
  let out = text;
  const known = secrets.filter((s): s is string => typeof s === "string" && s.length >= 6).sort((a, b) => b.length - a.length);
  for (const secret of known) out = out.split(secret).join("[redacted]");
  return out
    .replace(URL_CREDENTIALS, "$1[redacted]@")
    .replace(FLY_TOKEN, "FlyV1 [redacted]")
    .replace(SIGNED_QUERY, "$1[redacted]");
}

// ---------------------------------------------------------------------------
// The job

class ReleaseStepError extends Error {}

function tail(text: string, lines = 40): string {
  return text.trim().split("\n").slice(-lines).join("\n");
}

/** The image a release is pushed as. */
export function releaseImage(flyApp: string, tag: string): string {
  return `registry.fly.io/${flyApp}:${tag}`;
}

/**
 * The flyctl command that builds the release's image on Fly's remote builder
 * and pushes it to the app's registry, without deploying a machine (the
 * platform does that on "migrated"). Flags as documented for `fly deploy`:
 * --build-only builds and does not deploy, --push pushes the image after the
 * build, --image-label is the tag it is pushed under, --remote-only builds on
 * Fly's builder (the sandbox has no Docker daemon). The token is read from
 * FLY_API_TOKEN in the environment, not passed with --access-token, so it is
 * never on a command line.
 */
export function flyBuildCommand(ctx: Pick<ReleaseContext, "flyApp" | "tag">): string {
  return [
    FLYCTL,
    "deploy",
    RELEASE_DIR,
    `--config ${FLY_CONFIG}`,
    `--app ${ctx.flyApp}`,
    `--dockerfile ${RELEASE_DIR}/Dockerfile`,
    "--build-only",
    "--push",
    "--remote-only",
    `--image-label ${ctx.tag}`,
    "--yes",
  ].join(" ");
}

function checkContext(ctx: ReleaseContext): void {
  // Each goes into a shell command; nothing but its expected shape may.
  if (!/^[0-9a-f]{7,40}$/.test(ctx.commit)) throw new ReleaseStepError("The release's commit is not a git sha");
  if (!/^release-\d+$/.test(ctx.tag)) throw new ReleaseStepError("The release's tag is not release-<number>");
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(ctx.flyApp)) throw new ReleaseStepError("The release's Fly app name is not valid");
}

// ---------------------------------------------------------------------------
// The release's log, as its owner reads it

/** How often what has been printed is sent on, and how much at once (convex RELEASE_LOG_PIECE_CHARS). */
const LOG_FLUSH_MS = 800;
const LOG_PIECE_CHARS = 5500;
/** As many pieces as the platform keeps (convex RELEASE_LOG_PIECES). */
const LOG_PIECES = 400;

// Colour codes and cursor moves a terminal would act on, and the carriage
// returns progress bars redraw a line with.
const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]|${ESC}[@-Z\\\\-_]`, "g");

/**
 * Collects what a release prints and sends it on in pieces, in order.
 * Only whole lines leave it, each with credentials taken out first, so a
 * secret split across two chunks of output can never slip through. Never
 * throws and never holds the release up: a piece that cannot be sent is
 * dropped.
 */
export function releaseLog(options: {
  send: ((seq: number, text: string) => Promise<void>) | undefined;
  clean: (text: string) => string;
  /** The clock, for tests; the moment a line is complete is the moment it is stamped with. */
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  // A line as it is kept: when it was printed (milliseconds), a tab, the
  // line. The reader shows the time in its own zone.
  const stamped = (text: string) => {
    const at = now();
    return text
      .split("\n")
      .map((line) => `${at}\t${line}`)
      .join("\n");
  };
  let ready = "";
  let seq = 0;
  let sending: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    while (ready && seq < LOG_PIECES) {
      // Cut at the end of a line where there is one, so a piece never
      // ends in the middle of a line's time.
      const upTo = ready.length <= LOG_PIECE_CHARS ? ready.length : ready.lastIndexOf("\n", LOG_PIECE_CHARS) + 1 || LOG_PIECE_CHARS;
      let piece = ready.slice(0, upTo);
      ready = ready.slice(piece.length);
      const at = seq++;
      if (seq === LOG_PIECES) piece += `\n${now()}\t(the log is cut here)\n`;
      const send = options.send;
      if (send) sending = sending.then(() => send(at, piece)).catch(() => undefined);
    }
    if (seq >= LOG_PIECES) ready = "";
  };

  // One source of output, cut into lines on its own, so what two commands
  // print at the same moment never ends up in one line.
  const output = () => {
    let partial = "";
    return {
      write(text: string) {
        if (!options.send || seq >= LOG_PIECES) return;
        const lines = (partial + text.replace(ANSI, "").replace(/\r\n?/g, "\n")).split("\n");
        partial = lines.pop() ?? "";
        if (lines.length === 0) return;
        ready += stamped(options.clean(lines.join("\n"))) + "\n";
        if (ready.length >= LOG_PIECE_CHARS) flush();
        else timer ??= setTimeout(flush, LOG_FLUSH_MS);
      },
      /** Nothing more comes: a last line without its end is a line too. */
      end() {
        if (partial) ready += stamped(options.clean(partial)) + "\n";
        partial = "";
      },
    };
  };
  const main = output();

  return {
    /** A source of its own, for a command that runs beside another. */
    output,
    /** Output as it comes: any text, in any size of chunk. */
    write(text: string) {
      main.write(text);
    },
    /** One line of the job's own: a step's name, how it ended. */
    line(text: string) {
      this.write(`${text}\n`);
    },
    /** Send whatever is left and wait for it to land. */
    async end() {
      main.end();
      flush();
      await sending;
    },
  };
}

/** The command that checks the release's commit out of the bundle into RELEASE_DIR. */
function checkoutCommand(commit: string): string {
  return `git init -q ${RELEASE_DIR} && cd ${RELEASE_DIR} && git fetch -q ${BUNDLE} "+refs/heads/*:refs/remotes/bundle/*" "+refs/tags/*:refs/tags/*" && git -c advice.detachedHead=false checkout -q ${commit}`;
}

// The install, exactly as the lockfile says. With no lockfile at all
// --frozen-lockfile would take whatever is newest, so that is refused first
// (package-lock.json: an app from before the starter used Bun; Bun reads it).
// No install scripts: a dependency's postinstall has no business running
// with the database addresses in reach. The migrations need none.
const INSTALL =
  'test -f bun.lock || test -f package-lock.json || { echo "No bun.lock: ask the builder to run bun install and save it"; exit 1; }; ' +
  "bun install --frozen-lockfile --ignore-scripts";

// The release's one type check: the image build is told to leave it out
// (template-app/Dockerfile). typegen writes the route types next build would.
const TYPES = "node_modules/.bin/next typegen && node_modules/.bin/tsc --noEmit";

/**
 * An image build that prints nothing for this long has lost Fly's builder
 * (flyctl waits on a dead connection for good): it is stopped and started
 * again, at most STALL_RETRIES times. The last try has no such limit, so a
 * build that is only slow and quiet still ends.
 */
const STALL_MS = 3 * 60_000;
const STALL_RETRIES = 2;

/** How long a failure's report waits for the sandboxes to die first. */
const KILL_WAIT_MS = 10_000;

/** Settles when `work` does, or after `ms`, whichever is first. */
async function atMost(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/**
 * Run one release start to finish and report it. Never throws: every
 * failure is reported as "failed" with a redacted reason, and both
 * sandboxes are killed whatever happens.
 */
export async function runRelease(releaseId: string, deps: ReleaseDeps): Promise<void> {
  let ctx: ReleaseContext | null = null;
  let image: string | undefined;
  let restorePoint: number | undefined;
  const secrets = () => (ctx ? [ctx.deployToken, ctx.live.databaseUrl, ctx.scratchDatabaseUrl, ctx.repoGetUrl] : []);
  const say = (line: string) => deps.log(redact(`[release ${releaseId}] ${line}`, secrets()));
  // What the owner reads: each step by name, then what its command printed.
  const appendLog = deps.appendLog;
  const log = releaseLog({
    send: appendLog ? (seq, text) => appendLog(releaseId, seq, text) : undefined,
    clean: (text) => redact(text, secrets()),
  });

  // Set once the release failed: the side still working starts nothing more
  // and says nothing more, and its sandbox is killed under it.
  let over = false;
  // Kept from the moment each is asked for, so one still being made when the
  // release fails is killed as soon as it exists.
  const made: Promise<ReleaseSandbox>[] = [];
  const sandbox = (role: ReleaseSandboxRole): Promise<ReleaseSandbox> => {
    const making = deps.createSandbox(role);
    made.push(making);
    return making;
  };
  // Each on its own, so one that fails to die does not keep the other alive.
  let killed: Promise<unknown> | null = null;
  const killAll = () => (killed ??= Promise.all(made.map((making) => making.then((one) => one.kill()).catch(() => undefined))));

  const step = async (
    box: ReleaseSandbox,
    label: string,
    command: string,
    options: {
      envs?: Record<string, string>;
      timeoutMs?: number;
      cwd?: string;
      /** The program to stop and start again when it falls silent (STALL_MS). */
      retryWhenSilent?: string;
    } = {},
  ) => {
    if (over) throw new ReleaseStepError("The release already failed");
    say(label);
    log.line(`\n> ${label}`);
    const program = options.retryWhenSilent;
    const stallMs = deps.stallMs ?? STALL_MS;
    const attempt = async (watched: boolean) => {
      // Two sides print at once: each command's output is cut into lines apart.
      const out = log.output();
      let current = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let fellSilent: () => void = () => undefined;
      const silence = new Promise<null>((resolve) => (fellSilent = () => resolve(null)));
      const heard = () => {
        if (!watched) return;
        clearTimeout(timer);
        timer = setTimeout(fellSilent, stallMs);
      };
      heard();
      const run = box.run(command, {
        cwd: options.cwd ?? RELEASE_DIR,
        envs: options.envs,
        timeoutMs: options.timeoutMs ?? 300_000,
        onOutput: (text) => {
          if (!current) return;
          heard();
          if (!over) out.write(text);
        },
      });
      try {
        const result = await Promise.race([run, silence]);
        // Left behind: how it ends no longer matters.
        if (!result) run.catch(() => undefined);
        return result;
      } finally {
        clearTimeout(timer);
        current = false;
        if (!over) out.end();
      }
    };

    let result = await attempt(Boolean(program));
    for (let retries = 1; !result; retries++) {
      if (over) throw new ReleaseStepError("The release already failed");
      const line = `${label}: no answer for ${Math.round(stallMs / 60_000)} minutes, trying again`;
      say(line);
      log.line(line);
      // The silent one first, so two never push the same image at once.
      await box.run(`pkill -KILL -x ${program} || true`, { cwd: "/home/user", timeoutMs: KILL_WAIT_MS });
      result = await attempt(retries < STALL_RETRIES);
    }
    if (result.exitCode !== 0) {
      throw new ReleaseStepError(`${label} failed (exit ${result.exitCode}):\n${tail(`${result.stdout}\n${result.stderr}`)}`);
    }
    return result;
  };

  try {
    const release = await deps.releaseContext(releaseId);
    ctx = release;
    checkContext(release);

    // The source, at the release's commit, from the repository bundle.
    say(`fetching the repository for ${release.commit.slice(0, 7)}`);
    log.line(`Version ${release.number}, from ${release.commit.slice(0, 7)}`);
    const download = deps.download(release.repoGetUrl);

    // Before anything of the app's runs or is built: the files that keep a
    // stranger out are Casuro's own (./platform-files.ts).
    const vetted = (async () => {
      const [code, bundle] = await Promise.all([sandbox("code"), download]);
      await code.writeFile(BUNDLE, bundle);
      await step(code, "checkout", checkoutCommand(release.commit), { cwd: "/home/user" });
      const files = await step(code, "platform files", platformFilesCommand());
      const tampered = platformFilesProblem(files.stdout);
      if (tampered) throw new ReleaseStepError(tampered);
      return code;
    })();

    // One side: the app installed, its migrations run on the scratch branch
    // of live (one that fails there never reaches live), its types checked.
    const checked = vetted.then(async (code) => {
      await step(code, "tag", `git -c user.name="${PRODUCT_NAME}" -c user.email="${BUILDER_EMAIL}" tag -f -a ${release.tag} -m "Release ${release.number}" ${release.commit}`);
      await step(code, "install", INSTALL, { timeoutMs: 600_000 });
      await step(code, "migrations on a scratch copy of live", "bun run db:migrate", {
        envs: { DATABASE_URL: release.scratchDatabaseUrl },
      });
      await step(code, "check the types", TYPES);
      return code;
    });

    // The other, at the same time: the image, built and pushed by Fly from a
    // separate sandbox that holds the deploy token and runs no repository
    // code; no secret is read at build time.
    const built = (async () => {
      const [deploy, bundle] = await Promise.all([sandbox("deploy"), download]);
      await deploy.writeFile(BUNDLE, bundle);
      await vetted;
      // The Dockerfile is Casuro's own, whatever the app's repository holds:
      // it leaves the types to the check above and lets no app reach anything
      // shared on Fly's builder. The app's is removed first, since a link by
      // that name would be written through.
      await step(deploy, "checkout for the build", `${checkoutCommand(release.commit)} && rm -rf Dockerfile`, { cwd: "/home/user" });
      await deploy.writeFile(`${RELEASE_DIR}/Dockerfile`, deps.dockerfile());
      await deploy.writeFile(FLY_CONFIG, `app = "${release.flyApp}"\n`);
      await step(deploy, "flyctl", `test -x ${FLYCTL} || curl -fsSL https://fly.io/install.sh | FLYCTL_INSTALL=/home/user/.fly sh`, {
        cwd: "/home/user",
      });
      await step(deploy, "build and push the image", flyBuildCommand(release), {
        envs: { FLY_API_TOKEN: release.deployToken },
        timeoutMs: 1_200_000,
        retryWhenSilent: "flyctl",
      });
    })();

    // The first failure of either side ends the release; past this line both
    // have passed, and only now is there an image to speak of.
    const [code] = await Promise.all([checked, built]);
    image = releaseImage(release.flyApp, release.tag);
    await deps.reportRelease(releaseId, { step: "built", image });

    // The restore point is taken before live is touched, so the platform
    // can put the database back to it if the release has to be undone.
    restorePoint = deps.now();
    await step(code, "migrations on live", "bun run db:migrate", { envs: { DATABASE_URL: release.live.databaseUrl } });
    await deps.reportRelease(releaseId, { step: "migrated", image, restorePoint });
    say("migrated; the platform starts the machine");
    log.line(`\n> start\nBuilt and migrated. ${PRODUCT_NAME} is starting the app.`);
  } catch (error) {
    over = true;
    const raw = error instanceof Error ? error.message : String(error);
    const reason = redact(raw, secrets()).slice(0, 4000);
    say(`failed: ${reason}`);
    log.line(`\nFailed: ${reason}`);
    // First, so nothing still runs against a database the platform is about
    // to delete or put back.
    await atMost(KILL_WAIT_MS, killAll());
    await deps
      .reportRelease(releaseId, {
        step: "failed",
        error: reason,
        ...(image ? { image } : {}),
        ...(restorePoint !== undefined ? { restorePoint } : {}),
      })
      .catch((e: unknown) => say(`could not report the failure: ${e instanceof Error ? e.message : String(e)}`));
  } finally {
    await log.end().catch(() => undefined);
    await killAll();
  }
}

// ---------------------------------------------------------------------------
// The real dependencies: Convex through the glue secret, a fresh sandbox

function releaseSandbox(sandbox: Machine): ReleaseSandbox {
  return {
    async run(command, options = {}) {
      const result = await sandbox.commands
        .run(command, {
          cwd: options.cwd,
          envs: options.envs,
          timeoutMs: options.timeoutMs,
          onStdout: options.onOutput,
          onStderr: options.onOutput,
        })
        .catch((error: unknown) => {
          if (error instanceof CommandExitError) return error;
          throw error;
        });
      return { exitCode: result.exitCode ?? 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
    },
    async writeFile(path, data) {
      await sandbox.files.write(path, typeof data === "string" ? data : new Blob([data as BlobPart]));
    },
    async kill() {
      await sandbox.kill();
    },
  };
}

export function releaseDeps(): ReleaseDeps {
  return {
    async releaseContext(releaseId) {
      return (await convexClient().action(anyApi.microApps.builder.releaseContext, {
        secret: glueSecret(),
        releaseId,
      })) as ReleaseContext;
    },
    async reportRelease(releaseId, report) {
      await convexClient().mutation(anyApi.microApps.builder.reportRelease, {
        secret: glueSecret(),
        releaseId,
        ...report,
      });
    },
    async createSandbox(role) {
      // Short-lived on purpose: a release that hangs dies with its sandboxes
      // within the hour instead of holding live credentials indefinitely.
      return releaseSandbox(
        await machines.create({
          kind: "app",
          timeoutMs: 45 * 60 * 1000,
          disposable: true,
          labels: { purpose: "micro-app-release", role },
        }),
      );
    },
    async download(url) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`The repository could not be downloaded (${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    },
    dockerfile: () => readFileSync(resolve(process.cwd(), "template-app/Dockerfile"), "utf8"),
    now: () => Date.now(),
    log: (line) => console.log(line),
    async appendLog(releaseId, seq, text) {
      await convexClient().mutation(anyApi.microApps.builder.appendReleaseLog, { secret: glueSecret(), releaseId, seq, text });
    },
  };
}

// One run per release in this process; a repeated request while one runs is
// refused rather than started twice.
const running = new Set<string>();

/** Start a release in the background. False when that release is already running here. */
export function startRelease(releaseId: string, deps: ReleaseDeps = releaseDeps()): boolean {
  if (running.has(releaseId)) return false;
  running.add(releaseId);
  void runRelease(releaseId, deps).finally(() => running.delete(releaseId));
  return true;
}
