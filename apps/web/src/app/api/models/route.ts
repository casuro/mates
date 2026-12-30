import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import type { PublicModelRow } from "../../../../convex/ai/publicModels";
import { PUBLIC_MODELS } from "../../../../convex/lib/ai/editionModels";
import { publicModel, type PublicModel } from "@/lib/public-models";
import { siteUrl } from "@/lib/site";

// The models on offer. Where the list is public, for anyone: no sign-in, any origin.
// Elsewhere proxy.ts lets only a session through.

export const dynamic = "force-dynamic";

const listRef = makeFunctionReference<"query", Record<string, never>, PublicModelRow[]>("ai/publicModels:list");

const MINUTE = 60_000;
const FRESH = 5 * MINUTE;
/** How long the last good answer may stand in for a read that fails. */
const KEEP = 24 * 60 * MINUTE;

/** Kept by this server, so requests that get past the CDN do not each reach Convex. */
let last: { at: number; models: PublicModel[] } | null = null;

async function read(): Promise<PublicModel[]> {
  const convex = new ConvexHttpClient(process.env.NEXT_PUBLIC_CONVEX_URL!, {
    logger: false,
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) }),
  });
  if (!PUBLIC_MODELS) {
    const { getToken } = await auth();
    convex.setAuth((await getToken({ template: "convex" })) ?? "");
  }
  const rows = await convex.query(listRef, {});
  // We always offer some: none means the table has not been filled.
  if (!rows.length) throw new Error("no models are stored");
  const site = siteUrl();
  return rows.map((row) => publicModel(row, site));
}

/** Another site's page may read the list where it is public, and nowhere else. */
const ORIGINS: Record<string, string> = PUBLIC_MODELS ? { "Access-Control-Allow-Origin": "*" } : {};

const answer = ({ at, models }: NonNullable<typeof last>, cache: string) =>
  NextResponse.json({ readAt: new Date(at).toISOString(), models }, { headers: { ...ORIGINS, "Cache-Control": PUBLIC_MODELS ? cache : "private, no-store" } });

export async function GET() {
  if (!last || Date.now() - last.at >= FRESH) {
    try {
      last = { models: await read(), at: Date.now() };
    } catch (error) {
      // eslint-disable-next-line no-console -- the only trace of an outage the last good list hides
      console.error("[api/models] read failed", error);
      if (last && Date.now() - last.at < KEEP) return answer(last, "public, max-age=30");
      return NextResponse.json({ error: "models_unavailable" }, { status: 503, headers: { ...ORIGINS, "Cache-Control": "no-store" } });
    }
  }
  return answer(last, "public, max-age=300, stale-while-revalidate=600, stale-if-error=86400");
}
