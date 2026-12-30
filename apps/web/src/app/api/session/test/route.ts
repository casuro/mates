import { auth } from "@clerk/nextjs/server";
import { ConvexError } from "convex/values";
import { NextResponse, type NextRequest } from "next/server";
import { api } from "../../../../../convex/_generated/api";
import type { ProviderDraft } from "@/components/team/types";
import { convex, secret } from "@/lib/mcp/tasks";
import { NoProvider, keepFlow, newFlow, providerPage, whyNot } from "@/lib/owner-sign-in/provider";

// An admin tries a provider before it is saved.
//
//   POST { draft }   { id, url }: the page opens url in a new window and watches api.team.provider.testResult(id)

export const dynamic = "force-dynamic";

const KINDS = ["google", "microsoft", "okta", "oidc"] as const;
const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

function draftOf(body: unknown): ProviderDraft | null {
  const draft = (body as { draft?: Record<string, unknown> } | null)?.draft;
  const kind = KINDS.find((known) => known === draft?.kind);
  const { name = "", where = "", clientId, secret = "" } = draft ?? {};
  return kind && typeof name === "string" && typeof where === "string" && typeof clientId === "string" && typeof secret === "string" ? { kind, name, where, clientId, secret } : null;
}

export async function POST(req: NextRequest) {
  // JSON only: another site's form cannot send it.
  if (!req.headers.get("content-type")?.startsWith("application/json")) return answer({ error: "Send JSON." }, 415);
  const draft = draftOf(await req.json().catch(() => null));
  if (!draft) return answer({ error: "Fill in the provider." }, 400);
  try {
    const token = await (await auth()).getToken({ template: "convex" });
    if (!token) return answer({ error: "You are signed out." }, 401);
    const client = convex();
    client.setAuth(token);
    const flow = newFlow();
    const { id, ...begun } = await client.action(api.team.provider.startTest, { secret: secret(), ...flow, draft });
    const response = answer({ id, url: (await providerPage(begun, flow, true)).href });
    keepFlow(response, req, flow.state);
    return response;
  } catch (error) {
    if (error instanceof ConvexError && typeof error.data === "string") return answer({ error: error.data }, 400);
    if (error instanceof NoProvider) return answer({ error: whyNot(error) }, 400);
    // eslint-disable-next-line no-console -- an unexpected failure, for the server log; the name only, since Convex's message can repeat the secret
    console.error("[session] the test could not start", error instanceof Error ? error.name : "unknown");
    return answer({ error: "The server could not start the test. Try again." }, 503);
  }
}
