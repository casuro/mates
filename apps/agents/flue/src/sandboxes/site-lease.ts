import { anyApi } from "convex/server";
import { getDomain } from "tldts";
import { convexClient, glueSecret } from "../glue";

// One mate per site at a time on the owner's computer
// (convex/mates/siteLeases.ts): the browser tools take the site's lease
// before acting, wait a little for a mate that holds it, and give it up
// when the turn ends. A lease that cannot be read (Convex unreachable)
// never stops a browser: the action goes ahead.

const WAIT_MS = 20_000;
const POLL_MS = 2_000;

/** "https://mail.google.com/x" -> "google.com"; null when it is not a site. */
export function siteOf(url: string): string | null {
  const href = /^[a-z][a-z0-9+.-]*:/i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
  let host: string;
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    host = parsed.hostname;
  } catch {
    return null;
  }
  return getDomain(host, { allowPrivateDomains: true }) ?? (host || null);
}

/** The URL a page snapshot's header names ("page: <title> · <url> · scroll a/b"). */
export function pageUrl(snapshot: string): string | null {
  const head = snapshot.split("\n", 1)[0] ?? "";
  if (!head.startsWith("page: ")) return null;
  const parts = head.split(" · ");
  return parts.length >= 3 ? parts[parts.length - 2] : null;
}

async function tryAcquire(workspaceKey: string, mateId: string, domain: string): Promise<boolean> {
  try {
    const r = (await convexClient().mutation(anyApi.mates.siteLeases.acquire, {
      workspaceKey,
      mateId,
      domain,
      secret: glueSecret(),
    })) as { ok: boolean };
    return r.ok;
  } catch (error) {
    console.error(`[lease] could not take ${domain} for ${mateId}:`, error instanceof Error ? error.message : error);
    return true;
  }
}

/**
 * Take (or renew) the mate's lease on a site, waiting up to 20 seconds
 * for another mate that holds it. False when it is still held after that.
 */
export async function holdSite(
  workspaceKey: string,
  mateId: string,
  domain: string,
  { waitMs = WAIT_MS, pollMs = POLL_MS }: { waitMs?: number; pollMs?: number } = {}
): Promise<boolean> {
  if (await tryAcquire(workspaceKey, mateId, domain)) return true;
  console.log(`[lease] ${new Date().toISOString()} ${mateId} waits for ${domain}: another mate holds it`);
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    if (await tryAcquire(workspaceKey, mateId, domain)) {
      console.log(`[lease] ${new Date().toISOString()} ${mateId} took ${domain} after waiting`);
      return true;
    }
  }
  console.log(`[lease] ${new Date().toISOString()} ${mateId} gave up on ${domain}: still held`);
  return false;
}

/** Give up every site the mate holds. Best-effort: a lease left behind lapses in two minutes. */
export async function releaseSites(workspaceKey: string, mateId: string): Promise<void> {
  try {
    await convexClient().mutation(anyApi.mates.siteLeases.release, { workspaceKey, mateId, secret: glueSecret() });
  } catch (error) {
    console.error(`[lease] could not release ${mateId}'s sites:`, error instanceof Error ? error.message : error);
  }
}
