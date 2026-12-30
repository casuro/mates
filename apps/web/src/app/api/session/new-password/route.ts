import type { NextRequest } from "next/server";
import { api } from "../../../../../convex/_generated/api";
import { convex, secret } from "@/lib/mcp/tasks";
import { signIn, wordsOf } from "@/lib/owner-sign-in/route";

export const dynamic = "force-dynamic";

/** POST { token, password }: a new password through a link, and this browser is signed in (convex/team/people.ts). */
export async function POST(req: NextRequest): Promise<Response> {
  const words = await wordsOf(req, ["token", "password"] as const);
  return words instanceof Response ? words : await signIn(req, () => convex().action(api.team.people.newPassword, { secret: secret(), ...words, device: "Browser" }));
}
