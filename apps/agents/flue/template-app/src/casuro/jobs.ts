import "server-only";
import { gatewayEnv, platformEnv } from "./env";
import { verifyJob, type Job } from "./job-header";
import { CasuroPlatformError } from "./platform";

// Jobs: work done later, on a schedule, or again when it fails. A job is
// an ordinary POST route of the app; Casuro keeps the clock and calls the
// route through the gateway (a published app sleeps when idle, so a timer
// inside it would stop). Declare each job route in casuro.json "jobs";
// AGENTS.md, "Jobs", says how.
//
// Leaving Casuro: replace this file. enqueue() becomes a row in a queue
// table of your own, and isJob() a check of a shared key that your own
// cron sends when it calls the same routes.

export type { Job } from "./job-header";

export type EnqueueOptions = {
  /** Seconds from now; at most 30 days. Default: at once. */
  in?: number;
  /** Tries after the first, if it fails; 0 to 10. Default 3. */
  retries?: number;
};

const MESSAGES: Record<number, string> = {
  429: "Too many jobs are waiting; try again later",
};

export const jobs = {
  /**
   * Asks Casuro to call `path` (a job route declared in casuro.json) later
   * with `payload` as its JSON body. Returns the run's id.
   */
  async enqueue(path: string, payload?: unknown, options: EnqueueOptions = {}): Promise<{ id: string }> {
    const { CASURO_PLATFORM_URL: base, CASURO_APP_TOKEN: token } = platformEnv();
    if (!base || !token) throw new CasuroPlatformError("Casuro platform is not configured", 500);
    const res = await fetch(`${base.replace(/\/+$/, "")}/api/micro-apps/jobs.enqueue`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        path,
        ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {}),
        ...(options.in !== undefined ? { in: options.in } : {}),
        ...(options.retries !== undefined ? { retries: options.retries } : {}),
      }),
      cache: "no-store",
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new CasuroPlatformError(MESSAGES[res.status] ?? `Casuro jobs.enqueue failed (${res.status}) ${detail}`.trim(), res.status);
    }
    return (await res.json()) as { id: string };
  },
};

/** The run this request is, when Casuro's clock is calling; null for anyone else. */
export function jobOf(request: Request): Job | null {
  return verifyJob(request.headers, gatewayEnv(), Date.now(), {
    method: request.method,
    pathname: new URL(request.url).pathname,
  });
}

/** Whether this request is Casuro's clock calling. Every job route checks it first. */
export function isJob(request: Request): boolean {
  return jobOf(request) !== null;
}
