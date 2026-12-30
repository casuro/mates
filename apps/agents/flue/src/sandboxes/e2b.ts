/**
 * A cloud machine (providers/) as Flue's sandbox: what gives an agent its
 * file and shell tools. The caller owns the machine's lifecycle.
 */
import { sandboxFromDriver, SandboxOperationUnsupportedError } from '@flue/runtime';
import type { SandboxDriver, SandboxFactory, Sandbox, FileStat } from '@flue/runtime';
import { CommandExitError, machines, type Machine } from './providers';

// Sandbox ids by conversation, so a re-initialized environment reconnects to
// the sandbox that already holds the workspace. Flue re-runs createSandbox()
// whenever a submission resumes into a fresh process state (a dev-server
// module reload, a redeploy mid-run); a brand-new sandbox there silently
// discards every unsaved file. Kept on globalThis so it survives the module
// re-evaluation that causes the re-initialization in the first place.
const sandboxIds: Map<string, string> = ((globalThis as { __casuroSandboxIds?: Map<string, string> })
	.__casuroSandboxIds ??= new Map());

// Until the adapter's own keep-alive takes over.
const RECONNECT_TTL_MS = 5 * 60 * 1000;

/**
 * The conversation's sandbox: reconnect to the one it already has when it is
 * still running, otherwise create a new one and remember it.
 */
export async function reuseOrCreateSandbox(
	conversationId: string,
	create: () => Promise<Machine>,
	options: {
		// A sandbox id remembered outside this process (the application's
		// database), consulted when this process has none.
		hint?: string | null;
		// Called with the id of a sandbox this call created.
		onCreated?: (sandboxId: string) => void;
	} = {},
): Promise<Machine> {
	const existing = sandboxIds.get(conversationId) ?? options.hint ?? undefined;
	if (existing) {
		try {
			const sandbox = await machines.connect(existing, { timeoutMs: RECONNECT_TTL_MS });
			if (sandbox) {
				sandboxIds.set(conversationId, sandbox.sandboxId);
				return sandbox;
			}
		} catch {
			// Gone or unreachable: fall through to a fresh one.
		}
	}
	const sandbox = await create();
	sandboxIds.set(conversationId, sandbox.sandboxId);
	options.onCreated?.(sandbox.sandboxId);
	return sandbox;
}

/** Forget a sandbox that was replaced, so the next lookup does not reconnect to it. */
export function rememberSandbox(conversationId: string, sandbox: Machine): void {
	sandboxIds.set(conversationId, sandbox.sandboxId);
}

/** The id of the conversation's sandbox, when this process knows one. */
export function knownSandboxId(conversationId: string): string | undefined {
	return sandboxIds.get(conversationId);
}

/** Forget the conversation's sandbox: it was killed for good. */
export function forgetSandbox(conversationId: string): void {
	sandboxIds.delete(conversationId);
}

export interface E2BAdapterOptions {
	// Lifetime pushed out on activity; the sandbox is also created with it.
	keepAliveMs?: number;
	// Builds a replacement when the provider reports the sandbox gone. Without
	// it, a dead sandbox fails every operation for the rest of the conversation.
	recreate?: () => Promise<Machine>;
	// Tried before `recreate`: brings the SAME sandbox back (a paused one
	// resumed, say). On success the failed operation is retried silently;
	// null means it is really gone; a rejection that it could not be told, and
	// then nothing is replaced.
	recover?: () => Promise<Machine | null>;
	// Called on every operation, for lifetime management outside the adapter.
	onOperation?: () => void;
	// Called after every successful write (the model's write and edit tools
	// both land here). Lets the application checkpoint files without relying
	// on the model to remember a publish tool.
	afterWrite?: (path: string, content: string | Uint8Array) => void;
	// Called before anything that can change the sandbox (a write, a new
	// folder, a removal, a command); throwing refuses it, and the model reads
	// the error. Reads are never asked about.
	beforeChange?: () => Promise<void>;
	afterRemove?: (path: string) => void;
	// Called after every command (the model's bash tool), with its result.
	afterExec?: (command: string, result: { stdout: string; stderr: string; exitCode: number }) => void;
	// Working directory for the agent's tools. Defaults to the
	// home folder, /home/user.
	cwd?: string;
	// What the model is told when a dead sandbox was replaced.
	replacedMessage?: string;
	// Something the model has to know about this computer, asked after every
	// command and added to its output; undefined when there is nothing.
	notice?: () => string | undefined;
	// Whether the conversation was closed for good (its app was deleted).
	// Once it answers true the sandbox is never kept alive again and every
	// operation is refused.
	closed?: () => boolean;
}

// A sandbox that has seen no operation for this long stops being kept alive
// and expires on its own `keepAliveMs` deadline.
const HEARTBEAT_IDLE_LIMIT_MS = 30 * 60 * 1000;

export class E2BSandboxDriver implements SandboxDriver {
	// Keep-alive. The sandbox is created with a short lifetime; every
	// operation pushes the deadline out (throttled to one API call per
	// minute), and a heartbeat keeps pushing it while the conversation is
	// still active - a long delegate task can hold an agent for 15+
	// minutes without a single file operation, which is exactly when the
	// old activity-only extension let the sandbox expire under it. An
	// abandoned sandbox stops being extended after HEARTBEAT_IDLE_LIMIT_MS
	// and dies within keepAliveMs after that.
	private lastExtend = 0;
	private lastOperation = 0;
	private heartbeat: ReturnType<typeof setInterval> | undefined;

	constructor(
		private sandbox: Machine,
		private readonly options: E2BAdapterOptions = {},
	) {}

	private touch(): void {
		this.lastOperation = Date.now();
		this.options.onOperation?.();
		this.extend();
		this.ensureHeartbeat();
	}

	private extend(force = false): void {
		const ttl = this.options.keepAliveMs;
		if (!ttl || this.options.closed?.()) return;
		const now = Date.now();
		if (!force && now - this.lastExtend < 60_000) return;
		this.lastExtend = now;
		void this.sandbox.setTimeout(ttl).catch(() => {
			// Best-effort: a failed extension just means the original
			// deadline stands; the next operation or heartbeat retries.
			this.lastExtend = 0;
		});
	}

	private ensureHeartbeat(): void {
		const ttl = this.options.keepAliveMs;
		if (!ttl || this.heartbeat) return;
		this.heartbeat = setInterval(() => {
			if (this.options.closed?.() || Date.now() - this.lastOperation > HEARTBEAT_IDLE_LIMIT_MS) {
				clearInterval(this.heartbeat);
				this.heartbeat = undefined;
				return;
			}
			this.extend(true);
		}, Math.max(30_000, Math.floor(ttl / 2)));
		this.heartbeat.unref?.();
	}

	// Runs one provider call. When it fails because the sandbox is gone
	// (expired, killed), swap in a fresh one so the conversation can go on,
	// and tell the model plainly what happened instead of letting it retry
	// against a corpse.
	private async guarded<T>(run: (sandbox: Machine) => Promise<T>): Promise<T> {
		if (this.options.closed?.()) throw new Error('This conversation is closed; its sandbox is gone.');
		this.touch();
		try {
			return await run(this.sandbox);
		} catch (error) {
			if (!this.options.recreate && !this.options.recover) throw error;
			const alive = await this.sandbox.isRunning().catch(() => false);
			if (alive) throw error;
			const recovered = this.options.recover ? await this.options.recover() : null;
			if (recovered) {
				this.sandbox = recovered;
				this.lastExtend = 0;
				this.touch();
				return await run(this.sandbox);
			}
			if (!this.options.recreate) throw error;
			console.warn("[sandbox] replacing unavailable sandbox", { sandboxId: this.sandbox.sandboxId, cause: String(error) });
			this.sandbox = await this.options.recreate();
			this.lastExtend = 0;
			this.touch();
			throw new Error(
				this.options.replacedMessage ??
					'The sandbox had expired and was replaced with a fresh, empty one. Redo this step.',
				{ cause: error },
			);
		}
	}

	async readFile(path: string): Promise<string> {
		return this.guarded((sandbox) => sandbox.files.read(path));
	}

	async readFileBuffer(path: string): Promise<Uint8Array> {
		return this.guarded((sandbox) => sandbox.files.read(path, { format: 'bytes' }));
	}

	async writeFile(path: string, content: string | Uint8Array): Promise<void> {
		await this.options.beforeChange?.();
		await this.guarded((sandbox) => sandbox.files.write(path, content));
		this.options.afterWrite?.(path, content);
	}

	async stat(path: string): Promise<FileStat> {
		const info = await this.guarded((sandbox) => sandbox.files.info(path));
		return { isFile: info.type === 'file', isDirectory: info.type === 'dir', isSymbolicLink: info.isSymlink };
	}

	async readdir(path: string): Promise<string[]> {
		return this.guarded((sandbox) => sandbox.files.list(path));
	}

	async exists(path: string): Promise<boolean> {
		return this.guarded((sandbox) => sandbox.files.exists(path));
	}

	// Takes no options: makeDir creates parents along the way
	// unconditionally, so the driver's `recursive` changes nothing here.
	async mkdir(path: string): Promise<void> {
		await this.options.beforeChange?.();
		await this.guarded((sandbox) => sandbox.files.makeDir(path));
	}

	async rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
		await this.options.beforeChange?.();
		const unsupported = [
			options?.recursive ? 'recursive' : undefined,
			options?.force ? 'force' : undefined,
		].filter((option): option is string => option !== undefined);
		if (unsupported.length > 0) {
			throw new SandboxOperationUnsupportedError({
				operation: 'rm',
				provider: 'the computer',
				options: unsupported,
			});
		}
		await this.guarded((sandbox) => sandbox.files.remove(path));
		this.options.afterRemove?.(path);
	}

	async exec(
		command: string,
		options?: {
			cwd?: string;
			env?: Record<string, string>;
			timeoutMs?: number;
			signal?: AbortSignal;
		},
	): Promise<{ stdout: string; stderr: string; exitCode: number }> {
		// A command can write anything, so it counts as a change.
		await this.options.beforeChange?.();
		// The machine rejects on a non-zero exit; Flue's contract is to return it,
		// so the model reads the command's output instead of a bare error.
		const result = await this.guarded((sandbox) =>
			sandbox.commands
				.run(command, {
					cwd: options?.cwd,
					envs: options?.env,
					timeoutMs: options?.timeoutMs,
				})
				.catch((error: unknown) => {
					if (error instanceof CommandExitError) return error;
					throw error;
				}),
		);
		const outcome = {
			stdout: result.stdout ?? '',
			stderr: [result.stderr, this.options.notice?.()].filter(Boolean).join('\n'),
			exitCode: result.exitCode ?? 0,
		};
		this.options.afterExec?.(command, outcome);
		return outcome;
	}
}

/** Flue's sandbox factory for a machine that is up. */
export function e2b(sandbox: Machine, options?: E2BAdapterOptions): SandboxFactory {
	return {
		async createSandbox(): Promise<Sandbox> {
			const sandboxCwd = options?.cwd ?? '/home/user';
			const driver = new E2BSandboxDriver(sandbox, options);
			return sandboxFromDriver(driver, sandboxCwd);
		},
	};
}
