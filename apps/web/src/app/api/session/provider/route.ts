import { NextResponse, type NextRequest } from "next/server";
import { api } from "../../../../../convex/_generated/api";
import { convex, secret } from "@/lib/mcp/tasks";
import { keepFlow, newFlow, providerPage, refusedPage } from "@/lib/owner-sign-in/provider";
import { returnTo } from "@/lib/return-to";

// Sends somebody to the team's sign-in provider.
//
//   GET ?return_to=/path   to sign in, and go there then
//   GET ?join=<token>      to take up an invitation

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const next = returnTo(req.nextUrl.searchParams) ?? undefined;
  const back = (code: string) => NextResponse.redirect(refusedPage(code, next), { headers: { "cache-control": "no-store" } });
  try {
    const flow = newFlow();
    const begun = await convex().action(api.team.provider.start, { secret: secret(), ...flow, next, join: req.nextUrl.searchParams.get("join") ?? undefined });
    if ("refused" in begun) return back(begun.refused);
    const response = NextResponse.redirect(await providerPage(begun, flow), { headers: { "cache-control": "no-store" } });
    keepFlow(response, req, flow.state);
    return response;
  } catch (error) {
    // eslint-disable-next-line no-console -- an unexpected failure, for the server log; the name only, since Convex's message can repeat the arguments
    console.error("[session] the way to the provider failed", error instanceof Error ? error.name : "unknown");
    return back("unreachable");
  }
}
