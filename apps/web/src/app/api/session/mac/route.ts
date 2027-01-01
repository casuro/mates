import { createHash, randomBytes } from "node:crypto";
import { ConvexError } from "convex/values";
import { NextResponse, type NextRequest } from "next/server";
import { api } from "../../../../../convex/_generated/api";
import { convex, secret } from "@/lib/mcp/tasks";
import { SESSION_COOKIE, sessionOf, signedIn } from "@/lib/owner-sign-in/session";

// The Mac and iPhone apps' sign-in through the browser (convex/team/mac.ts).
//
//   PUT  { challenge }                the signed-in person lets it in: a one-time code
//   POST { code, verifier, device }   the app trades it for a session

export const dynamic = "force-dynamic";

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
const read = async (req: NextRequest) =>
  // JSON only: another site's form cannot send it.
  req.headers.get("content-type")?.startsWith("application/json") ? ((await req.json().catch(() => null)) as Record<string, unknown> | null) : null;

export async function PUT(req: NextRequest) {
  const body = await read(req);
  if (typeof body?.challenge !== "string") return answer({ error: "Start again in the app." }, 400);
  // A browser's session only: it is the person who presses the button.
  const session = sessionOf(null, req.cookies.get(SESSION_COOKIE)?.value);
  try {
    const signed = session ? await signedIn(session, true) : null;
    if (!signed) return answer({ error: "signed_out" }, 401);
    const code = randomBytes(32).toString("hex");
    const client = convex();
    client.setAuth(signed.token);
    await client.mutation(api.team.mac.allow, { codeHash: createHash("sha256").update(code).digest("hex"), challenge: body.challenge });
    return answer({ code });
  } catch (error) {
    if (error instanceof ConvexError) return answer({ error: String(error.data) }, 403);
    return failed(error);
  }
}

export async function POST(req: NextRequest) {
  const body = await read(req);
  const { code, verifier, device } = body ?? {};
  if (typeof code !== "string" || typeof verifier !== "string") return answer({ error: "Start again in the app." }, 400);
  try {
    const opened = await convex().action(api.team.mac.trade, { secret: secret(), code, verifier, device: typeof device === "string" ? device : "Mac" });
    return opened ? answer(opened) : answer({ error: "This sign-in is over. Try again." }, 401);
  } catch (error) {
    return failed(error);
  }
}

function failed(error: unknown) {
  // The name only: Convex's message can repeat the arguments, the code among them.
  // eslint-disable-next-line no-console -- an unexpected failure, for the server log
  console.error("[session] the Mac app's sign-in failed", error instanceof Error ? error.name : "unknown");
  return answer({ error: "The server did not answer. Try again." }, 503);
}
