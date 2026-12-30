import { NextResponse, type NextRequest } from "next/server";
import { setSession } from "./cookie";

// What the routes for a person's own password share (src/app/api/session/).

export const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

/** The words a page sent; one left out is "". JSON only: another site's form cannot send it. */
export async function wordsOf<K extends string>(req: NextRequest, keys: readonly K[]): Promise<Record<K, string> | NextResponse> {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return answer({ error: "Send JSON." }, 415);
  const body = ((await req.json().catch(() => null)) ?? {}) as Partial<Record<K, unknown>>;
  return Object.fromEntries(keys.map((key) => [key, typeof body[key] === "string" ? body[key] : ""])) as Record<K, string>;
}

export function failed(error: unknown): NextResponse {
  // The name only: Convex's message can repeat the arguments, the passwords among them.
  // eslint-disable-next-line no-console -- an unexpected failure, for the server log
  console.error("[session] a password was not taken", error instanceof Error ? error.name : "unknown");
  return answer({ error: "The server did not answer. Try again." }, 503);
}

/** Signs the browser in with what `work` opened, or says why not. */
export async function signIn(req: NextRequest, work: () => Promise<{ session: string } | { refused: string }>): Promise<NextResponse> {
  try {
    const opened = await work();
    if ("refused" in opened) return answer({ error: opened.refused }, 400);
    const response = answer({ ok: true });
    setSession(response, req, opened.session);
    return response;
  } catch (error) {
    return failed(error);
  }
}
