import { createHash, createHmac, randomUUID } from "node:crypto";

// AWS Signature Version 4 query presigning, written out so the app needs no
// AWS SDK. The bucket is S3-compatible (Tigris on Mates). URLs are
// virtual-hosted style, `https://<bucket>.<endpoint host>/<key>`: Tigris
// buckets made since February 2025 answer no other, and AWS S3 and R2 take
// it too. Pure: the clock and the credentials are passed in.

export type S3Config = {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
};

const sha256Hex = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");
const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data, "utf8").digest();

// RFC 3986 encoding as SigV4 wants it: only A-Z a-z 0-9 - . _ ~ stay as they are.
export function uriEncode(value: string, keepSlash = false): string {
  let out = "";
  for (const ch of value) {
    if (/[A-Za-z0-9\-._~]/.test(ch) || (keepSlash && ch === "/")) out += ch;
    else for (const byte of Buffer.from(ch, "utf8")) out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

function amzDate(now: number): { date: string; stamp: string } {
  const iso = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return { date: iso.slice(0, 8), stamp: iso };
}

export type PresignInput = {
  method: "GET" | "PUT";
  host: string;
  path: string; // already encoded, starts with "/"
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  // Temporary credentials come with a session token, which S3 expects as a
  // signed X-Amz-Security-Token query parameter. Mates' keys have none;
  // this is for an app run on its owner's own storage.
  sessionToken?: string;
  expiresIn: number; // seconds
  now: number;
  headers?: Record<string, string>; // extra headers the client must send, signed
};

export function presignRequest(input: PresignInput): string {
  const { date, stamp } = amzDate(input.now);
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const headers: Record<string, string> = { host: input.host };
  for (const [k, v] of Object.entries(input.headers ?? {})) headers[k.toLowerCase()] = v.trim();
  const headerNames = Object.keys(headers).sort();
  const signedHeaders = headerNames.join(";");

  const query: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${input.accessKeyId}/${scope}`,
    "X-Amz-Date": stamp,
    "X-Amz-Expires": String(input.expiresIn),
    "X-Amz-SignedHeaders": signedHeaders,
    ...(input.sessionToken ? { "X-Amz-Security-Token": input.sessionToken } : {}),
  };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(query[k])}`)
    .join("&");
  const canonicalRequest = [
    input.method,
    input.path,
    canonicalQuery,
    headerNames.map((h) => `${h}:${headers[h]}\n`).join(""),
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${input.secretAccessKey}`, date);
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
  return `${canonicalQuery}&X-Amz-Signature=${signature}`;
}

// A key the app passes is relative to its folder. It may not climb out of it,
// whatever it contains; the bucket credentials reach only the folder anyway,
// but a clear refusal here beats a confusing 403 from the bucket.
export function objectKey(prefix: string, key: string): string {
  if (!prefix || !prefix.endsWith("/")) throw new Error("S3_PREFIX must end in /");
  if (typeof key !== "string" || !key) throw new Error("File key is empty");
  if (key.length > 900) throw new Error("File key is too long");
  if (key.startsWith("/") || key.includes("\\") || /[\u0000-\u001f\u007f]/.test(key)) {
    throw new Error("File key is not allowed");
  }
  if (key.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("File key is not allowed");
  }
  const full = prefix + key;
  if (!full.startsWith(prefix)) throw new Error("File key is not allowed");
  return full;
}

// A fresh key for an upload: a random folder keeps two files of the same name
// apart, and the name is kept (made safe) so a download has a sensible name.
export function newUploadKey(name: string, id: string = randomUUID()): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const safe = base
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+/, "")
    .slice(0, 120);
  return `uploads/${id}/${safe || "file"}`;
}

function objectUrlParts(config: S3Config, key: string): { origin: string; host: string; path: string } {
  const endpoint = new URL(config.endpoint);
  const fullKey = objectKey(config.prefix, key);
  const host = `${config.bucket}.${endpoint.host}`;
  const basePath = endpoint.pathname.replace(/\/+$/, "");
  const path = `${basePath}/${uriEncode(fullKey, true)}`;
  return { origin: `${endpoint.protocol}//${host}`, host, path };
}

export const PRESIGN_SECONDS = 15 * 60;

export function presignUpload(config: S3Config, key: string, contentType: string, now: number): string {
  const { origin, host, path } = objectUrlParts(config, key);
  const query = presignRequest({
    method: "PUT",
    host,
    path,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    sessionToken: config.sessionToken,
    expiresIn: PRESIGN_SECONDS,
    now,
    headers: { "content-type": contentType },
  });
  return `${origin}${path}?${query}`;
}

export function presignDownload(config: S3Config, key: string, now: number): string {
  const { origin, host, path } = objectUrlParts(config, key);
  const query = presignRequest({
    method: "GET",
    host,
    path,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    sessionToken: config.sessionToken,
    expiresIn: PRESIGN_SECONDS,
    now,
  });
  return `${origin}${path}?${query}`;
}

export function s3ConfigFromEnv(env: Record<string, string | undefined>): S3Config {
  const config = {
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    prefix: env.S3_PREFIX,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  };
  for (const [name, value] of Object.entries(config)) {
    if (!value) throw new Error(`File storage is not configured (${name} is missing)`);
  }
  // Optional: only temporary credentials carry one; Mates sets none.
  return { ...(config as S3Config), ...(env.S3_SESSION_TOKEN ? { sessionToken: env.S3_SESSION_TOKEN } : {}) };
}
