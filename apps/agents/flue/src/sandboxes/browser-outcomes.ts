import { anyApi } from "convex/server";
import { getDomain } from "tldts";
import { convexClient, glueSecret } from "../glue";
import { classify, type Classification } from "./bot-check";

// Every page a mate's browser reaches, counted: fine, challenged, blocked
// or failed, by which vendor, under which browser configuration. One
// browserOutcomes row each (convex/mates/browserOutcomes.ts).
// The daemon reports what it saw after every open and every action that
// took the page somewhere else; the page is classified here, and only its
// registrable domain and the verdict leave: no path, no title, no text.

/** What the daemon reports about the page an action reached. */
export interface ReportedOutcome {
  // The page's host (the daemon never sends the path).
  domain: string;
  status?: number | null;
  headers?: Record<string, string>;
  frameHosts?: string[];
  title?: string;
  textHead?: string;
  // The open itself failed (DNS, timeout, a refused connection).
  failed?: boolean;
}

/** "www.shop.example.co.uk" -> "example.co.uk"; an IP or a bare host stays itself. */
export function registrableDomain(host: string): string {
  const bare = host.trim().toLowerCase().replace(/\.$/, "");
  return getDomain(bare, { allowPrivateDomains: false }) ?? bare;
}

/**
 * Classify the page an action reached and record it, best-effort and
 * detached: a lost row never slows or fails the browser tool. Returns the
 * verdict for the snapshot's hint, or nothing when the open failed.
 */
export function noteOutcome(
  context: { workspaceKey: string; mateId: string; configId: string },
  reported: ReportedOutcome
): Classification | undefined {
  const verdict = reported.failed
    ? undefined
    : classify({
        status: reported.status ?? undefined,
        headers: reported.headers,
        frameHosts: reported.frameHosts,
        title: reported.title,
        text: reported.textHead,
      });
  const domain = reported.domain ? registrableDomain(reported.domain) : "";
  if (!domain) return verdict;
  void Promise.resolve()
    .then(() =>
      convexClient().mutation(anyApi.mates.browserOutcomes.record, {
        secret: glueSecret(),
        workspaceKey: context.workspaceKey,
        mateId: context.mateId,
        configId: context.configId,
        domain,
        outcome: verdict?.outcome ?? "error",
        ...(verdict?.vendor ? { vendor: verdict.vendor } : {}),
      })
    )
    .catch((error) =>
      console.warn("[browser] outcome not recorded:", error instanceof Error ? error.message : error)
    );
  return verdict;
}
