// Jobs: Casuro's clock calls an
// app's job route through the gateway, so the call wakes a sleeping app and
// is signed for the app like any other request.
//
// - The clock (Convex) signs its call with MICRO_APPS_GATEWAY_SECRET, the
//   secret the platform and the gateway already share: `x-casuro-clock`
//   (base64url JSON of the run) and `x-casuro-clock-signature`, over the
//   host, method, path and that header, within a minute of its time.
// - Such a call goes on with no visitor, no sign-in and no human check,
//   with `casuro-job` (the run) and `casuro-job-signature`, keyed by the
//   app's own gateway secret, which the starter's isJob() checks. The names
//   do not start with x-casuro- because the starter's proxy.ts deletes
//   those before a route reads them; the gateway deletes any copy a caller
//   sends, so only it can set them.
// - Anyone else calling a declared job path is refused here, before the app.

import { base64urlDecodeText, base64urlEncodeText, hmacHex, hmacHexVerify } from "./encoding.ts";
import { PRODUCT_NAMES } from "./mark";

export const CLOCK_HEADER = "x-casuro-clock";
export const CLOCK_SIGNATURE_HEADER = "x-casuro-clock-signature";
export const JOB_HEADER = "casuro-job";
export const JOB_SIGNATURE_HEADER = "casuro-job-signature";

// How far the clock's time may be from the gateway's.
export const CLOCK_SKEW_MS = 60_000;

export type JobSource = "schedule" | "app" | "owner";
export type Job = { id: string; attempt: number; source: JobSource; at: number };

const SOURCES: readonly JobSource[] = ["schedule", "app", "owner"];

function parseJob(header: string): Job | null {
  const text = base64urlDecodeText(header);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const j = value as Record<string, unknown>;
  if (typeof j.id !== "string" || !/^[A-Za-z0-9_:-]{1,64}$/.test(j.id)) return null;
  if (typeof j.attempt !== "number" || !Number.isInteger(j.attempt) || j.attempt < 1 || j.attempt > 100) return null;
  if (!SOURCES.includes(j.source as JobSource)) return null;
  if (typeof j.at !== "number" || !Number.isFinite(j.at)) return null;
  return { id: j.id, attempt: j.attempt, source: j.source as JobSource, at: j.at };
}

export function clockMessage(host: string, method: string, pathname: string, header: string): string {
  return `clock.${host.toLowerCase()}.${method.toUpperCase()}.${pathname}.${header}`;
}

/** The run a request names when it is Casuro's clock calling this host, method and path; null for anyone else. */
export async function verifyClock(request: Request, secret: string | undefined, now: number): Promise<Job | null> {
  if (!secret) return null;
  const header = request.headers.get(CLOCK_HEADER);
  const signature = request.headers.get(CLOCK_SIGNATURE_HEADER);
  if (!header || !signature || header.length > 1024) return null;
  const url = new URL(request.url);
  if (!(await hmacHexVerify(secret, clockMessage(url.host, request.method, url.pathname, header), signature))) return null;
  const job = parseJob(header);
  if (!job || Math.abs(now - job.at) > CLOCK_SKEW_MS) return null;
  return job;
}

export function jobMessage(appId: string, method: string, pathname: string, header: string): string {
  return `job.${appId}.${method.toUpperCase()}.${pathname}.${header}`;
}

/** The headers that tell the app a request is a job, signed with its own gateway secret at the gateway's time. */
export async function jobHeaders(input: {
  appId: string;
  gatewaySecret: string;
  method: string;
  pathname: string;
  job: Job;
  now: number;
}): Promise<Record<string, string>> {
  const { id, attempt, source } = input.job;
  const header = base64urlEncodeText(JSON.stringify({ id, attempt, source, at: Math.floor(input.now) }));
  return {
    [JOB_HEADER]: header,
    [JOB_SIGNATURE_HEADER]: await hmacHex(input.gatewaySecret, jobMessage(input.appId, input.method, input.pathname, header)),
  };
}

/** Every incoming casuro-* header goes (the x-casuro-* ones go in signature.ts), so only the gateway names a job. */
export function stripJobHeaders(headers: Headers): void {
  const names: string[] = [];
  headers.forEach((_value, name) => {
    if (name.toLowerCase().startsWith("casuro-")) names.push(name);
  });
  for (const name of names) headers.delete(name);
}

// A path as the app's router may read it: percent escapes decoded, repeated
// and trailing slashes dropped, lower case. Compared this way, no spelling of
// a job path gets past the refusal below.
function normalPath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  return decoded.replace(/\/{2,}/g, "/").replace(/\/+$/, "").toLowerCase() || "/";
}

/** Whether a request's path is one of the app's job routes, however it is spelled. */
export function isJobPath(pathname: string, jobPaths: readonly string[]): boolean {
  if (jobPaths.length === 0) return false;
  const path = normalPath(pathname);
  // A path that does not decode is not a page of the app either.
  if (path === null) return true;
  return jobPaths.some((job) => normalPath(job) === path);
}

export function jobRefused(): Response {
  return new Response(`Only ${PRODUCT_NAMES} clock may call this route.\n`, {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
