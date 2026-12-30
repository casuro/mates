import { ConvexError } from "convex/values";
import { NextResponse, type NextRequest } from "next/server";
import { api } from "../../../../../convex/_generated/api";
import { convexAsCaller } from "@/lib/flue/proxy";
import { convex, secret } from "@/lib/mcp/tasks";
import { SESSION_COOKIE, forget, sessionOf } from "@/lib/owner-sign-in/session";

// What somebody changes of their own account (convex/team/people.ts):
//
//   POST { name }            another name
//   POST { current, next }   another password, which signs out every other device

export const dynamic = "force-dynamic";

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(req: NextRequest) {
  // JSON only: another site's form cannot send it.
  if (!req.headers.get("content-type")?.startsWith("application/json")) return answer({ error: "Send JSON." }, 415);
  const body = (await req.json().catch(() => null)) as { name?: unknown; current?: unknown; next?: unknown } | null;
  try {
    const session = sessionOf(req.headers.get("authorization"), req.cookies.get(SESSION_COOKIE)?.value);
    const caller = session ? await convexAsCaller() : null;
    if (!session || !caller) return answer({ error: "Sign in again." }, 401);
    if (typeof body?.name === "string") {
      await caller.mutation(api.team.people.changeName, { name: body.name });
      forget(session);
      return answer({ ok: true });
    }
    if (typeof body?.current !== "string" || typeof body.next !== "string") return answer({ error: "Enter both passwords." }, 400);
    const changed = await convex().action(api.team.people.changePassword, { secret: secret(), session, current: body.current, next: body.next });
    return "refused" in changed ? answer({ error: changed.refused }, 400) : answer({ ok: true });
  } catch (error) {
    if (error instanceof ConvexError && typeof error.data === "string") return answer({ error: error.data }, 400);
    // The name only: Convex's message can repeat the arguments, the passwords among them.
    // eslint-disable-next-line no-console -- an unexpected failure, for the server log
    console.error("[session] an account was not changed", error instanceof Error ? error.name : "unknown");
    return answer({ error: "That could not be saved. Try again." }, 503);
  }
}
