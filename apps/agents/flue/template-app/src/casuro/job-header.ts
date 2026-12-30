import { createHmac, timingSafeEqual } from "node:crypto";

// The gateway's mark on a call from Casuro's clock.
// Pure, like signature.ts, so it can be tested and so jobs.ts and
// the gateway agree. The mark is two headers, signed with the app's own
// CASURO_GATEWAY_SECRET over the method, the path and the run, so it holds
// on its own: the gateway deletes any copy a caller sends, and a request
// that did not come through the gateway cannot make one.

export const JOB_HEADER = "casuro-job";
export const JOB_SIGNATURE_HEADER = "casuro-job-signature";
// A mark older or newer than this is refused, as a visitor's signature is.
export const JOB_MAX_SKEW_MS = 60_000;

export type JobSource = "schedule" | "app" | "owner";

/** Which run of a job this call is: its id, which try (from 1), and who asked for it. */
export type Job = { id: string; attempt: number; source: JobSource; at: number };

type HeaderReader = { get(name: string): string | null };

export function signJob(secret: string, appId: string, method: string, pathname: string, header: string): string {
  return createHmac("sha256", secret).update(`job.${appId}.${method.toUpperCase()}.${pathname}.${header}`).digest("hex");
}

export function encodeJob(job: Job): string {
  const { id, attempt, source, at } = job;
  return Buffer.from(JSON.stringify({ id, attempt, source, at }), "utf8").toString("base64url");
}

function decodeJob(header: string): Job | null {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const j = value as Record<string, unknown>;
  if (typeof j.id !== "string" || !j.id) return null;
  if (typeof j.attempt !== "number" || !Number.isInteger(j.attempt) || j.attempt < 1) return null;
  if (j.source !== "schedule" && j.source !== "app" && j.source !== "owner") return null;
  if (typeof j.at !== "number") return null;
  return { id: j.id, attempt: j.attempt, source: j.source, at: j.at };
}

function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a.toLowerCase(), "hex"), Buffer.from(b.toLowerCase(), "hex"));
}

/**
 * The run a request is, when the gateway marked it as Casuro's clock for
 * this app, method and path within the last minute; null for anyone else,
 * and always null without a gateway secret (local development).
 */
export function verifyJob(
  headers: HeaderReader,
  env: { CASURO_APP_ID?: string; CASURO_GATEWAY_SECRET?: string },
  now: number,
  request: { method: string; pathname: string },
): Job | null {
  const secret = env.CASURO_GATEWAY_SECRET;
  const appId = env.CASURO_APP_ID;
  const header = headers.get(JOB_HEADER);
  const signature = headers.get(JOB_SIGNATURE_HEADER);
  if (!secret || !appId || !header || !signature) return null;
  if (!safeEqualHex(signature, signJob(secret, appId, request.method, request.pathname, header))) return null;
  const job = decodeJob(header);
  if (!job || Math.abs(now - job.at) > JOB_MAX_SKEW_MS) return null;
  return job;
}
