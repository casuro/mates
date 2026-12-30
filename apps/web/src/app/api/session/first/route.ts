import { NextResponse, type NextRequest } from "next/server";
import { api } from "../../../../../convex/_generated/api";
import { convex, secret } from "@/lib/mcp/tasks";
import { callerAddress } from "@/lib/owner-sign-in/address";
import { setSession } from "@/lib/owner-sign-in/cookie";
import { waitMessage } from "@/lib/owner-sign-in/refusals";

// The first start (convex/team/server.ts), with the one-time password the
// setup step printed.
//
//   POST { oneTime }                          whether it is right
//   POST { oneTime, name, email, password }   makes the first admin and signs them in

export const dynamic = "force-dynamic";

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
const text = (value: unknown) => (typeof value === "string" ? value : "");

export async function POST(req: NextRequest) {
  // JSON only: another site's form cannot send it.
  if (!req.headers.get("content-type")?.startsWith("application/json")) return answer({ error: "Send JSON." }, 415);
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const oneTime = text(body.oneTime);
  if (!oneTime) return answer({ error: "Enter the password." }, 400);
  const from = callerAddress(req.headers);
  try {
    const made =
      body.email === undefined
        ? await convex().action(api.team.server.checkOneTime, { secret: secret(), password: oneTime, from })
        : await convex().action(api.team.server.createAdmin, { secret: secret(), oneTime, from, device: "Browser", name: text(body.name), email: text(body.email), password: text(body.password) });
    if ("session" in made) {
      const response = answer({ ok: true });
      setSession(response, req, made.session);
      return response;
    }
    if ("ok" in made) return answer(made);
    if (made.refused === "invalid") return answer({ error: made.why }, 400);
    if (made.refused === "wait") return answer({ error: waitMessage(made.waitMs) }, 429);
    if (made.refused === "done") return answer({ error: "This server is set up already. Sign in.", done: true }, 409);
    return answer({ error: "That is not the one-time password." }, 401);
  } catch (error) {
    // The name only: Convex's message can repeat the arguments, the passwords among them.
    // eslint-disable-next-line no-console -- an unexpected failure, for the server log
    console.error("[session] the first start failed", error instanceof Error ? error.name : "unknown");
    return answer({ error: "The server did not answer. Try again." }, 503);
  }
}
