// Files on Tigris, Fly.io's S3-compatible object storage: two buckets per
// app, one per space, each with its own access key that reaches only that
// bucket, and presigned URLs for the platform's own objects in one platform
// bucket. Signed by hand over Web Crypto (sigv4.ts): the default Convex
// runtime has no AWS SDK.
//
// Why Tigris and not R2: R2 can
// confine a key to a prefix only as a temporary credential that lasts at
// most 7 days, which needed a daily renewal. A Tigris key is an ordinary
// key that never expires, given a role on one bucket, so each space gets a
// bucket and a key of its own and nothing has to be renewed.
//
// Every call is signed with the platform's admin key (an org-wide Admin key
// made in the Tigris console), SigV4 with service `s3` and region `auto`:
//
// - Buckets: S3 CreateBucket and DeleteBucket on t3.storage.dev
//   (https://www.tigrisdata.com/docs/buckets/create-bucket/), addressed
//   virtual-hosted style, `<bucket>.t3.storage.dev`, since buckets made after
//   February 2025 no longer answer path-style URLs
//   (https://www.tigrisdata.com/blog/virtual-hosted-urls/).
// - Keys: Tigris's IAM endpoint (https://www.tigrisdata.com/docs/iam/manage-access-key/).
//   Plain IAM CreateAccessKey cannot give a key a bucket role, so this uses
//   the actions Tigris's own SDK and CLI use for `access-keys create` with
//   bucket roles (@tigrisdata/iam: CreateAccessKeyWithBucketsRole,
//   ListAccessKeys with `?Detailed`, DeleteAccessKey), each a form POST.

import { httpRequest, providerError, type HttpOptions, type HttpResponse } from "./http";
import { presignUrl, queryString, sha256Hex, signHeaders, uriEncode, type SigV4Credentials } from "./sigv4";
import {
  FILES_PREFIX,
  PLATFORM_PREFIX,
  PRESIGN_EXPIRES_SECONDS,
  appBucket,
  validBucketName,
  type FilesProvider,
  type Space,
} from "./types";

export const TIGRIS_S3_HOST = "t3.storage.dev";
export const TIGRIS_S3_ENDPOINT = `https://${TIGRIS_S3_HOST}`;
export const TIGRIS_IAM_ENDPOINT = "https://iam.storage.dev";
export const TIGRIS_REGION = "auto";
// The bucket role an app's key gets on its one bucket: its objects and
// nothing else. Editor would also let the app change the bucket's ACL and
// make it public, so the platform sets the one bucket setting an app needs,
// CORS for uploads from its own pages, itself at provisioning
// (https://www.tigrisdata.com/docs/concepts/authnz/).
export const APP_KEY_ROLE = "ReadWrite";
// `no_default_allow` in Tigris's numbering (0 is `standard`). A standard
// key may also create buckets, list the organization's buckets and make
// keys of its own (same page); an app's key must reach its own bucket and
// nothing else.
export const APP_KEY_SCOPE_NO_DEFAULT_ALLOW = 1;

const SPACES: Space[] = ["live", "preview"];
const FORM = "application/x-www-form-urlencoded";

export type TigrisConfig = {
  accessKeyId: string;
  secretAccessKey: string;
  platformBucket: string;
};
export type TigrisOptions = HttpOptions & {
  now?: () => Date;
  // Where MICRO_APPS_RESOURCE_PREFIX is read from, for the buckets' names.
  env?: Record<string, string | undefined>;
};

type IamKey = { access_key_id?: string; username?: string };

// A key the platform may presign: under `_platform/`, with no empty, `.`
// or `..` segment that a URL parser would fold into another path.
export function platformKey(key: string): boolean {
  if (!key.startsWith(PLATFORM_PREFIX) || key.length > 1024) return false;
  return key
    .slice(PLATFORM_PREFIX.length)
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

export function bucketOrigin(bucket: string): string {
  return `https://${bucket}.${TIGRIS_S3_HOST}`;
}

export class TigrisFiles implements FilesProvider {
  constructor(
    private readonly config: TigrisConfig,
    private readonly options: TigrisOptions = {},
  ) {}

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private credentials(): SigV4Credentials {
    return { accessKeyId: this.config.accessKeyId, secretAccessKey: this.config.secretAccessKey };
  }

  private secrets(): string[] {
    return [this.config.secretAccessKey];
  }

  private bucket(op: string, appId: string, space: Space): string {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(appId)) throw providerError("tigris", op, "invalid app id");
    const bucket = appBucket(appId, space, this.options.env ?? process.env);
    if (!validBucketName(bucket)) throw providerError("tigris", op, `${bucket} is not a valid bucket name`);
    return bucket;
  }

  // One S3 call on a bucket, signed in the Authorization header.
  private async s3(
    op: string,
    input: {
      method: "GET" | "PUT" | "DELETE";
      bucket: string;
      path?: string;
      query?: Record<string, string>;
      headers?: Record<string, string>;
      body?: string;
      allow?: number[];
    },
  ): Promise<HttpResponse> {
    const origin = bucketOrigin(input.bucket);
    const path = input.path ?? "/";
    const query = input.query ?? {};
    const headers = await signHeaders({
      method: input.method,
      origin,
      path,
      query,
      region: TIGRIS_REGION,
      credentials: this.credentials(),
      headers: input.headers,
      ...(input.body !== undefined ? { payloadHash: await sha256Hex(input.body) } : {}),
      at: this.now(),
    });
    const search = Object.keys(query).length ? `?${queryString(query)}` : "";
    return httpRequest(
      {
        provider: "tigris",
        operation: op,
        method: input.method,
        url: `${origin}${path}${search}`,
        headers,
        ...(input.body !== undefined ? { body: input.body } : {}),
        allow: input.allow,
        secrets: this.secrets(),
      },
      this.options,
    );
  }

  // One IAM action: a form POST to `/?<action>`, signed with the body's hash.
  private async iam(op: string, action: Record<string, string>, form: Record<string, string>, allow?: number[]) {
    const body = new URLSearchParams(form).toString();
    const headers = await signHeaders({
      method: "POST",
      origin: TIGRIS_IAM_ENDPOINT,
      path: "/",
      query: action,
      region: TIGRIS_REGION,
      credentials: this.credentials(),
      headers: { "content-type": FORM, accept: "application/json" },
      payloadHash: await sha256Hex(body),
      at: this.now(),
    });
    return httpRequest(
      {
        provider: "tigris",
        operation: op,
        method: "POST",
        url: `${TIGRIS_IAM_ENDPOINT}/?${queryString(action)}`,
        headers,
        body,
        allow,
        secrets: this.secrets(),
      },
      this.options,
    );
  }

  // Lets the app's own pages upload to and read from the bucket with the
  // presigned URLs its server makes, and no other site. PutBucketCors wants
  // a body checksum; Web Crypto has no MD5, so it is sent as SHA-256, which
  // S3 accepts in place of Content-MD5.
  private async putCors(op: string, bucket: string, origins: string[]): Promise<void> {
    for (const origin of origins) {
      if (!/^https:\/\/[a-z0-9.-]+$/.test(origin)) throw providerError("tigris", op, "a CORS origin must be https://<host>");
    }
    const body = corsXml(origins);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
    const checksum = btoa(String.fromCharCode(...digest));
    await this.s3(op, {
      method: "PUT",
      bucket,
      query: { cors: "" },
      headers: { "content-type": "application/xml", "x-amz-checksum-sha256": checksum, "x-amz-sdk-checksum-algorithm": "SHA256" },
      body,
    });
  }

  // Creates the bucket, or finds it already ours. Bucket names are global
  // across Tigris, so a 409 is ours only if our admin key can read it.
  private async ensureBucket(op: string, bucket: string): Promise<void> {
    const made = await this.s3(op, { method: "PUT", bucket, allow: [409] });
    if (made.status !== 409) return;
    const probe = await this.s3(op, {
      method: "GET",
      bucket,
      query: { "list-type": "2", "max-keys": "0" },
      allow: [403, 404],
    });
    if (probe.status !== 200) throw providerError("tigris", op, `bucket ${bucket} belongs to another account`, 409);
  }

  // Every key of the organization, a page at a time.
  private async listKeys(op: string): Promise<IamKey[]> {
    const keys: IamKey[] = [];
    let marker: string | undefined;
    for (let page = 0; page < 100; page++) {
      const form: Record<string, string> = { Action: "ListAccessKeys", MaxItems: "1000" };
      if (marker) form.Marker = marker;
      const res = await this.iam(op, { Detailed: "" }, form);
      const body = res.json as { Keys?: IamKey[]; IsTruncated?: boolean; Marker?: string } | null;
      keys.push(...(body?.Keys ?? []));
      marker = body?.IsTruncated && body.Marker ? body.Marker : undefined;
      if (!marker) break;
    }
    return keys;
  }

  // Deletes the keys named after any of these buckets, so a space never has
  // more than the one key the platform last handed out.
  private async deleteKeysNamed(op: string, names: string[]): Promise<void> {
    for (const key of await this.listKeys(op)) {
      if (!key.access_key_id || !key.username || !names.includes(key.username)) continue;
      await this.iam(
        op,
        { Action: "DeleteAccessKey" },
        { Action: "DeleteAccessKey", Version: "2010-05-08", AccessKeyId: key.access_key_id },
        [404],
      );
    }
  }

  async createPrefix({ appId, space, origins }: { appId: string; space: Space; origins?: string[] }) {
    const op = "createPrefix";
    if (space !== "live" && space !== "preview") throw providerError("tigris", op, "a space is required");
    const bucket = this.bucket(op, appId, space);
    await this.ensureBucket(op, bucket);
    if (origins?.length) await this.putCors(op, bucket, origins);
    // Tigris shows a secret only when the key is made, so an earlier key of
    // this space (a retried provisioning) cannot be returned again; it is
    // deleted rather than left behind still holding access.
    await this.deleteKeysNamed(op, [bucket]);
    const res = await this.iam(
      op,
      { Action: "CreateAccessKeyWithBucketsRole" },
      {
        Req: JSON.stringify({
          req_uuid: crypto.randomUUID(),
          name: bucket,
          buckets_role: [{ bucket, role: APP_KEY_ROLE }],
          access_key_scope: APP_KEY_SCOPE_NO_DEFAULT_ALLOW,
        }),
      },
    );
    const key = (res.json as { CreateAccessKeyResult?: { AccessKey?: { AccessKeyId?: string; SecretAccessKey?: string } } } | null)
      ?.CreateAccessKeyResult?.AccessKey;
    if (!key?.AccessKeyId || !key.SecretAccessKey) throw providerError("tigris", op, "no key in the response", res.status);
    return {
      bucket,
      prefix: FILES_PREFIX,
      endpoint: TIGRIS_S3_ENDPOINT,
      region: TIGRIS_REGION,
      accessKeyId: key.AccessKeyId,
      secretAccessKey: key.SecretAccessKey,
    };
  }

  async setOrigins({ appId, space, origins }: { appId: string; space: Space; origins: string[] }) {
    const op = "setOrigins";
    await this.putCors(op, this.bucket(op, appId, space), origins);
  }

  // Both spaces' keys, then both buckets. DeleteBucket is sent with
  // `Tigris-Force-Delete`, which Tigris's SDK sends to remove a bucket with
  // its objects; should a bucket still answer that it is not empty, it is
  // emptied object by object and deleted again.
  async deletePrefix({ appId }: { appId: string }) {
    const op = "deletePrefix";
    const buckets = SPACES.map((space) => this.bucket(op, appId, space));
    await this.deleteKeysNamed(op, buckets);
    for (const bucket of buckets) {
      const res = await this.s3(op, {
        method: "DELETE",
        bucket,
        headers: { "tigris-force-delete": "true" },
        allow: [404, 409],
      });
      if (res.status !== 409) continue;
      await this.emptyBucket(op, bucket);
      await this.s3(op, { method: "DELETE", bucket, allow: [404] });
    }
  }

  async deletePlatformObject({ key }: { key: string }) {
    const op = "deletePlatformObject";
    if (!platformKey(key)) throw providerError("tigris", op, `refusing a key outside ${PLATFORM_PREFIX}`);
    this.platformOrigin(op);
    await this.s3(op, { method: "DELETE", bucket: this.config.platformBucket, path: `/${uriEncode(key, true)}`, allow: [404] });
  }

  async listPlatformObjects({ prefix }: { prefix: string }) {
    const op = "listPlatformObjects";
    // A whole folder of ours, never a part of a name.
    if (!prefix.endsWith("/") || !platformKey(prefix.slice(0, -1))) throw providerError("tigris", op, `refusing a folder outside ${PLATFORM_PREFIX}`);
    this.platformOrigin(op);
    const keys: string[] = [];
    for await (const key of this.listObjects(op, this.config.platformBucket, prefix)) keys.push(key);
    return keys;
  }

  async leftovers({ appId, platformKeys = [] }: { appId: string; platformKeys?: string[] }) {
    const op = "leftovers";
    const found: string[] = [];
    const buckets = SPACES.map((space) => this.bucket(op, appId, space));
    for (const bucket of buckets) {
      const res = await this.s3(op, { method: "GET", bucket, query: { "list-type": "2", "max-keys": "1" }, allow: [403, 404] });
      if (res.status === 200) found.push(`bucket ${bucket}`);
    }
    for (const key of await this.listKeys(op)) {
      if (buckets.includes(key.username ?? "")) found.push(`access key for ${key.username}`);
    }
    for (const key of platformKeys) {
      if (!platformKey(key)) continue;
      const res = await this.s3(op, { method: "GET", bucket: this.config.platformBucket, path: `/${uriEncode(key, true)}`, allow: [403, 404] });
      if (res.status === 200) found.push(`platform object ${key}`);
    }
    return found;
  }

  // A bucket's keys, a page at a time (ListObjectsV2); none when it is gone.
  private async *listObjects(op: string, bucket: string, prefix?: string): AsyncGenerator<string> {
    let continuation: string | undefined;
    do {
      const query: Record<string, string> = { "list-type": "2", ...(prefix ? { prefix } : {}) };
      if (continuation) query["continuation-token"] = continuation;
      const listed = await this.s3(op, { method: "GET", bucket, query, allow: [404] });
      if (listed.status === 404) return;
      yield* xmlValues(listed.text, "Key");
      const truncated = xmlValues(listed.text, "IsTruncated")[0] === "true";
      continuation = truncated ? xmlValues(listed.text, "NextContinuationToken")[0] : undefined;
    } while (continuation);
  }

  // Lists the bucket a page at a time (ListObjectsV2) and deletes each
  // object. One DELETE per key rather than DeleteObjects, which needs a
  // Content-MD5 that Web Crypto cannot compute.
  private async emptyBucket(op: string, bucket: string): Promise<void> {
    for await (const key of this.listObjects(op, bucket)) {
      await this.s3(op, { method: "DELETE", bucket, path: `/${uriEncode(key, true)}`, allow: [404] });
    }
  }

  private platformOrigin(op: string): string {
    if (!validBucketName(this.config.platformBucket)) {
      throw providerError("tigris", op, `${this.config.platformBucket} is not a valid bucket name`);
    }
    return bucketOrigin(this.config.platformBucket);
  }

  // When a content type is given it is signed, so the uploader must send
  // exactly that Content-Type (the builder sends application/octet-stream
  // for bundles) and the object is stored with it. An empty one signs only
  // the host.
  async presignPut({ key, contentType }: { key: string; contentType: string }) {
    if (!platformKey(key)) throw providerError("tigris", "presignPut", `refusing a key outside ${PLATFORM_PREFIX}`);
    return presignUrl({
      method: "PUT",
      origin: this.platformOrigin("presignPut"),
      path: `/${uriEncode(key, true)}`,
      region: TIGRIS_REGION,
      credentials: this.credentials(),
      expiresSeconds: PRESIGN_EXPIRES_SECONDS,
      headers: contentType ? { "content-type": contentType } : undefined,
      at: this.now(),
    });
  }

  async presignGet({ key }: { key: string }) {
    if (!platformKey(key)) throw providerError("tigris", "presignGet", `refusing a key outside ${PLATFORM_PREFIX}`);
    return presignUrl({
      method: "GET",
      origin: this.platformOrigin("presignGet"),
      path: `/${uriEncode(key, true)}`,
      region: TIGRIS_REGION,
      credentials: this.credentials(),
      expiresSeconds: PRESIGN_EXPIRES_SECONDS,
      at: this.now(),
    });
  }
}

// The text of every <tag>...</tag> in an S3 XML answer, entities decoded.
function xmlValues(xml: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g");
  for (let m = re.exec(xml); m; m = re.exec(xml)) out.push(decodeXml(m[1]));
  return out;
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

/** The bucket CORS rules for an app's own origins: browser uploads (PUT) and reads (GET, HEAD). */
export function corsXml(origins: string[]): string {
  const allowed = origins.map((o) => `<AllowedOrigin>${o}</AllowedOrigin>`).join("");
  return (
    `<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration><CORSRule>${allowed}` +
    `<AllowedMethod>GET</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedMethod>PUT</AllowedMethod>` +
    `<AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds>` +
    `</CORSRule></CORSConfiguration>`
  );
}
