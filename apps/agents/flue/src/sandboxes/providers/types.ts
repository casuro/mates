// The cloud machines mates and apps work on, as the rest of the code needs
// them. Each file beside this one is one provider's way to give them; the
// list is index.ts, and README.md says how to add one.
//
// What a caller may count on, whoever the provider is:
// - The user is `user`, its home /home/user, and sudo asks for no password.
// - A machine past its deadline (setTimeout) is paused, not deleted, unless
//   it was made as a disposable one.
// - pause() keeps the disk. Programs may or may not be running after a
//   resume, and /tmp may be empty: check, and start again what is needed.
// - Relative paths are from the home folder.

import type { ImageRecipe } from "../images/recipe";

export type FileData = string | ArrayBuffer | Uint8Array | Blob;

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  envs?: Record<string, string>;
  user?: "user" | "root";
  /** One minute when left out; 0 for no limit. */
  timeoutMs?: number;
  onStdout?: (text: string) => void;
  onStderr?: (text: string) => void;
}

/** A program started and left running. */
export interface BackgroundCommand {
  pid: number;
  kill(): Promise<void>;
}

/** Where a port of a machine is reached, and what a request has to carry to be let in (secrets: never log them). */
export interface PortAddress {
  /** "https://..." */
  origin: string;
  /** Sent with every request by whoever stands in front of the port; none for a public one. */
  headers: Record<string, string>;
}

/** A request to `host` leaves the machine with these headers added outside it, so the values are never on it. */
export interface HeaderRule {
  host: string;
  headers: Record<string, string>;
}

export interface Machine {
  /** What the machine is remembered by: "<provider>:<the provider's own id>" (index.ts). */
  readonly sandboxId: string;
  commands: {
    /** Rejects with CommandExitError on a non-zero exit, and with CommandTimeoutError past the limit. */
    run(command: string, options?: RunOptions): Promise<CommandResult>;
    /** Starts a program that outlives the call. */
    start(command: string, options?: Omit<RunOptions, "timeoutMs">): Promise<BackgroundCommand>;
  };
  files: {
    read(path: string): Promise<string>;
    read(path: string, options: { format: "bytes" }): Promise<Uint8Array>;
    /** Folders on the way are made. */
    write(path: string, data: FileData): Promise<void>;
    write(files: { path: string; data: FileData }[]): Promise<void>;
    exists(path: string): Promise<boolean>;
    info(path: string): Promise<{ type: "file" | "dir"; isSymlink: boolean }>;
    /** The names in a folder. */
    list(path: string): Promise<string[]>;
    makeDir(path: string): Promise<void>;
    /** Rejects when there is nothing at the path. */
    remove(path: string): Promise<void>;
  };
  /**
   * The address of a port, which must listen on 0.0.0.0. On a desktop it is
   * open to whoever has it; on an app's machine a request needs `headers`.
   */
  expose(port: number): Promise<PortAddress>;
  /** Sets every rule at once. Missing where the provider cannot do it. */
  setHeaderRules?(rules: HeaderRule[]): Promise<void>;
  isRunning(): Promise<boolean>;
  /** The deadline is `ms` from now. */
  setTimeout(ms: number): Promise<void>;
  pause(): Promise<void>;
  /** Deletes the machine and its disk, for good. */
  kill(): Promise<void>;
}

/**
 * desktop: a mate's computer. app: an app's builder, its releases and
 * checks. Which saved image each starts from is the provider's to know.
 */
export type MachineKind = "desktop" | "app";

/** What a machine of a kind is made from: a saved image and the build of it. */
export interface MachineImage {
  /** The provider's name for the image. */
  image: string;
  build: string;
}

export interface MachineInfo {
  sandboxId: string;
  state: "starting" | "running" | "paused" | "failed";
  labels: Record<string, string>;
  /** The image it was made from, by the provider's name for it; undefined when that cannot be told. */
  image?: string;
}

export interface CreateMachine {
  kind: MachineKind;
  timeoutMs: number;
  labels?: Record<string, string>;
  /** Deleted at its deadline, not paused: for a machine nobody comes back to, or one that holds live credentials (a release's). */
  disposable?: boolean;
  /** How long it is kept once paused, before it may be deleted; for good when left out. */
  pausedForMs?: number;
}

export type ConnectMachine = Pick<CreateMachine, "timeoutMs" | "pausedForMs">;

export interface Provider {
  create(options: CreateMachine): Promise<Machine>;
  /** The machine, running (resumed when it was paused), or null when it is gone for good. Any other trouble rejects. */
  connect(id: string, options: ConnectMachine): Promise<Machine | null>;
  /** Null when there is no such machine. Never wakes it. */
  info(id: string): Promise<MachineInfo | null>;
  /** Every machine that carries all these labels. */
  find(labels: Record<string, string>): Promise<MachineInfo[]>;
  /** Deletes a machine for good. False when there was none. */
  kill(id: string): Promise<boolean>;
  /** What a machine of this kind made now would be made from; null when it is made without a saved image, or that cannot be told. */
  image(kind: MachineKind): Promise<MachineImage | null>;
  /**
   * For a provider that deletes a paused machine after a while: keeps the
   * ones that are to stay, images included, for another while. Called once
   * a day, and never at the cost of a machine in use. Left out by a provider
   * that keeps them until they are deleted.
   */
  renew?(): Promise<void>;
}

/**
 * Turns a recipe into the image new machines of its kind are made from, in
 * place of the one there is. Rejects, leaving that one, when a step fails.
 */
export type MakeImage = (recipe: ImageRecipe) => Promise<MachineImage>;

/** One line of the list (index.ts). */
export interface ProviderEntry {
  /** Kept with every machine, so it never changes. Lower case letters and digits. */
  id: string;
  name: string;
  /** The variable whose value switches it on. */
  key: string;
  load(): Promise<Provider>;
  /** Makes its images (scripts/build-images.ts). */
  images(): Promise<MakeImage>;
}

export class CommandExitError extends Error implements CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  constructor(result: CommandResult) {
    super(`exit status ${result.exitCode}`);
    this.name = "CommandExitError";
    this.exitCode = result.exitCode;
    this.stdout = result.stdout;
    this.stderr = result.stderr;
  }
}

export class CommandTimeoutError extends Error {
  constructor(ms: number) {
    super(`The command did not end in ${Math.round(ms / 1000)} seconds`);
    this.name = "CommandTimeoutError";
  }
}
