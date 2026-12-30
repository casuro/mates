// AWS Signature Version 4 for S3-compatible storage, written over Web
// Crypto because the default Convex runtime has no AWS SDK and no Node
// crypto. Two forms: a presigned URL (query string) and signed headers for
// the calls the platform makes itself (list, delete).
// https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html

export type SigV4Credentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
export const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(data)));
}

async function hmac(key: BufferSource, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, encoder.encode(data));
}

// RFC 3986 encoding as S3 wants it: everything but A-Z a-z 0-9 - _ . ~ is
// percent-encoded, and in a path "/" is kept.
export function uriEncode(value: string, keepSlash = false): string {
  const encoded = encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return keepSlash ? encoded.replace(/%2F/g, "/") : encoded;
}

// "20130524T000000Z" and "20130524" for a moment.
export function amzDates(at: Date): { amzDate: string; dateStamp: string } {
  const amzDate = at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

function canonicalQuery(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(params[k])}`)
    .join("&");
}

async function signature(input: {
  secretAccessKey: string;
  dateStamp: string;
  region: string;
  service: string;
  stringToSign: string;
}): Promise<string> {
  const kDate = await hmac(encoder.encode(`AWS4${input.secretAccessKey}`), input.dateStamp);
  const kRegion = await hmac(kDate, input.region);
  const kService = await hmac(kRegion, input.service);
  const kSigning = await hmac(kService, "aws4_request");
  return toHex(await hmac(kSigning, input.stringToSign));
}

function canonicalHeaders(headers: Record<string, string>): { canonical: string; signed: string } {
  const entries = Object.entries(headers)
    .map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    canonical: entries.map(([k, v]) => `${k}:${v}\n`).join(""),
    signed: entries.map(([k]) => k).join(";"),
  };
}

// A presigned URL. `path` is the already-encoded absolute path
// (`/bucket/key`); `headers` are the headers the caller must send, and
// signs, besides `host`.
export async function presignUrl(input: {
  method: "GET" | "PUT" | "DELETE" | "HEAD";
  origin: string; // "https://host"
  path: string;
  region: string;
  service?: string;
  credentials: SigV4Credentials;
  expiresSeconds: number;
  at?: Date;
  headers?: Record<string, string>;
  query?: Record<string, string>;
}): Promise<string> {
  const service = input.service ?? "s3";
  const host = new URL(input.origin).host;
  const { amzDate, dateStamp } = amzDates(input.at ?? new Date());
  const scope = `${dateStamp}/${input.region}/${service}/aws4_request`;
  const { canonical, signed } = canonicalHeaders({ host, ...(input.headers ?? {}) });
  const params: Record<string, string> = {
    ...(input.query ?? {}),
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${input.credentials.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(input.expiresSeconds),
    "X-Amz-SignedHeaders": signed,
  };
  if (input.credentials.sessionToken) params["X-Amz-Security-Token"] = input.credentials.sessionToken;
  const query = canonicalQuery(params);
  const canonicalRequest = [input.method, input.path, query, canonical, signed, UNSIGNED_PAYLOAD].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  const sig = await signature({
    secretAccessKey: input.credentials.secretAccessKey,
    dateStamp,
    region: input.region,
    service,
    stringToSign,
  });
  return `${input.origin}${input.path}?${query}&X-Amz-Signature=${sig}`;
}

// Headers for a request signed in the Authorization header. Returns every
// header to send (host is left to fetch, which sets the same value).
export async function signHeaders(input: {
  method: string;
  origin: string;
  path: string;
  query?: Record<string, string>;
  region: string;
  service?: string;
  credentials: SigV4Credentials;
  headers?: Record<string, string>;
  payloadHash?: string;
  at?: Date;
}): Promise<Record<string, string>> {
  const service = input.service ?? "s3";
  const host = new URL(input.origin).host;
  const { amzDate, dateStamp } = amzDates(input.at ?? new Date());
  const scope = `${dateStamp}/${input.region}/${service}/aws4_request`;
  const payloadHash = input.payloadHash ?? EMPTY_SHA256;
  const toSign: Record<string, string> = {
    ...(input.headers ?? {}),
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (input.credentials.sessionToken) toSign["x-amz-security-token"] = input.credentials.sessionToken;
  const { canonical, signed } = canonicalHeaders(toSign);
  const canonicalRequest = [
    input.method,
    input.path,
    canonicalQuery(input.query ?? {}),
    canonical,
    signed,
    payloadHash,
  ].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  const sig = await signature({
    secretAccessKey: input.credentials.secretAccessKey,
    dateStamp,
    region: input.region,
    service,
    stringToSign,
  });
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(toSign)) if (k !== "host") out[k] = v;
  out.authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope},SignedHeaders=${signed},Signature=${sig}`;
  return out;
}

export function queryString(params: Record<string, string>): string {
  return canonicalQuery(params);
}
