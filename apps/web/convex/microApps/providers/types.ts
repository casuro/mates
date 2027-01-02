// The one interface the platform uses to reach Fly.io (machines), Neon
// (databases) and Tigris (files). The real
// implementations are fly.ts,
// neon.ts and tigris.ts, the fake is fake.ts, and index.ts picks between them.

export type MachineSize = "shared-1x-256" | "shared-1x-512" | "shared-1x-1024";

export type ProviderName = "fly" | "neon" | "tigris" | "fake";

export interface Providers {
  machines: {
    // A Fly app with the given name (the platform passes resourceName(appId),
    // never the slug); returns a deploy token scoped to that one app.
    createApp(input: { name: string }): Promise<{ appName: string; url: string; deployToken: string }>;
    // Creates or replaces the app's one machine on the image, with env as plain config
    // and secrets as Fly secrets; auto-stop when idle, and auto-start on request
    // unless `autostart` is false (a paused app's machine must stay down).
    deploy(input: {
      appName: string;
      image: string;
      env: Record<string, string>;
      secrets: Record<string, string>;
      size: MachineSize;
      autostart?: boolean;
    }): Promise<{ machineId: string }>;
    stop(input: { appName: string }): Promise<void>;
    start(input: { appName: string }): Promise<void>;
    destroyApp(input: { appName: string }): Promise<void>;
    // Whether the app is still there (the round trip's leftover check).
    exists(input: { appName: string }): Promise<boolean>;
    // What the app's server printed of late, oldest first: the host keeps a
    // limited tail of it, across restarts. Text written by the app's own
    // code: the caller takes the app's secrets out of it (liveLogs.ts).
    logs(input: { appName: string }): Promise<MachineLogLine[]>;
  };
  databases: {
    createProject(input: { name: string }): Promise<{
      projectId: string;
      live: { branchId: string; connectionUri: string };
      preview: { branchId: string; connectionUri: string };
    }>;
    createBranch(input: { projectId: string; parentBranchId: string; name: string }): Promise<{
      branchId: string;
      connectionUri: string;
    }>;
    resetBranch(input: { projectId: string; branchId: string; toTimestamp: number }): Promise<void>;
    deleteBranch(input: { projectId: string; branchId: string }): Promise<void>;
    deleteProject(input: { projectId: string }): Promise<void>;
    // The projects of exactly this name, so one whose id was never saved (a
    // setup that stopped half way) can still be removed.
    findProjects(input: { name: string }): Promise<string[]>;
    exists(input: { projectId: string }): Promise<boolean>;
  };
  files: {
    // The space's own bucket, made if it is missing, and a key that reaches
    // only that bucket. `prefix` is the folder of the bucket the app keeps
    // its files in. The key does not expire, but Tigris shows a secret only
    // once, so a second call replaces the space's key with a new one: the
    // bucket is the same, the old key stops working.
    // `origins`: the https origins whose pages may upload to and read from
    // the bucket in a browser (its CORS rules); the app's key cannot change them.
    createPrefix(input: { appId: string; space: Space; origins?: string[] }): Promise<{
      bucket: string;
      prefix: string;
      endpoint: string;
      region: string;
      accessKeyId: string;
      secretAccessKey: string;
    }>;
    // Replaces the space's bucket's CORS rules with these origins (the
    // app's address changed before its first release); the key stays.
    setOrigins(input: { appId: string; space: Space; origins: string[] }): Promise<void>;
    // Deletes both spaces' buckets with every object in them, and their keys.
    // Named from the app id, as createPrefix names them; one already gone
    // counts as done.
    deletePrefix(input: { appId: string }): Promise<void>;
    // Presigned URLs (SigV4, 15 min) for the platform's own objects, e.g. repository bundles.
    presignPut(input: { key: string; contentType: string }): Promise<string>;
    presignGet(input: { key: string }): Promise<string>;
    // One of the platform's own objects (an app's repository bundle), gone
    // already counting as done.
    deletePlatformObject(input: { key: string }): Promise<void>;
    // The platform's own objects under a folder ("_platform/repos/<app>/").
    listPlatformObjects(input: { prefix: string }): Promise<string[]>;
    // What is still there of an app's files: its buckets and their keys, by
    // name, and whether a platform object is; empty when nothing is.
    leftovers(input: { appId: string; platformKeys?: string[] }): Promise<string[]>;
  };
}

export type MachineLogLine = { at: number; level: string; text: string };

export type MachinesProvider = Providers["machines"];
export type DatabasesProvider = Providers["databases"];
export type FilesProvider = Providers["files"];

// Thrown by every provider method. The message is built from the vendor's
// error text after redaction (see http.ts), so it can be stored on a
// release row or logged without leaking a token, password or connection
// string. `status` is the HTTP status, or 0 when no response came back
// (timeout, network, missing configuration, refused input).
export class ProviderError extends Error {
  readonly provider: ProviderName;
  readonly operation: string;
  readonly status: number;

  constructor(input: { provider: ProviderName; operation: string; status: number; message: string }) {
    super(`${input.provider} ${input.operation}: ${input.message}`);
    this.name = "ProviderError";
    this.provider = input.provider;
    this.operation = input.operation;
    this.status = input.status;
  }
}

export type Space = "live" | "preview";

// Platform objects (repository bundles) live under this prefix of the
// platform's own bucket, apart from every app's buckets.
export const PLATFORM_PREFIX = "_platform/";

// The folder of a space's bucket the app's files go in. The key reaches the
// whole bucket; the folder is there because the starter's S3_PREFIX must
// name one, and so that the bucket can later hold other things beside it.
export const FILES_PREFIX = "files/";

// How long a presigned URL is good for, in seconds (contract: 15 min).
export const PRESIGN_EXPIRES_SECONDS = 15 * 60;

// What an app's Fly app, Neon project and buckets are called: made from the
// app id, not the slug, so a name never collides in Fly's or Tigris's global
// namespace, never clashes between two Casuro deployments sharing a vendor
// account (the prefix tells them apart), and a renamed slug cannot point at
// someone else's resources. Lower case, as Fly and Tigris require.
export function resourceName(appId: string, env: Record<string, string | undefined> = process.env): string {
  const prefix = env.MICRO_APPS_RESOURCE_PREFIX?.trim() || "casuro";
  return `${prefix}-${appId}`.toLowerCase();
}

// One space's bucket. Preview and live each have their own, with its own
// key, so code running in the builder's sandbox can never reach the
// launched app's files.
export function appBucket(appId: string, space: Space, env: Record<string, string | undefined> = process.env): string {
  return `${resourceName(appId, env)}-${space}`;
}

// Tigris's bucket rules (https://www.tigrisdata.com/docs/buckets/bucket-rules/):
// 3 to 63 lower-case letters, digits, dots and hyphens, starting and ending
// with a letter or digit, not shaped like an IP address, no `xn--` prefix
// or `-s3alias` suffix. Dots are refused here too: a bucket is reached as
// `<bucket>.t3.storage.dev`, and a dot would break that name's certificate.
export function validBucketName(name: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name) && !name.startsWith("xn--") && !name.endsWith("-s3alias");
}
