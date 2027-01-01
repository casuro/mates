import { api } from "../../../../convex/_generated/api";
import { convex } from "@/lib/mcp/tasks";

// What the Mac app and the iPhone app ask a server for, once, when a person gives it this
// address (apps/desktop/electron/cloud/servers.cjs). Public by design: the
// pages already send these values to every visitor. `mates` is the version of
// this answer, and 1 is the only one the app reads. `signIn`: how to get in,
// here with an email and its password at /api/session; the app takes no other
// word for a Mates server. `browser`: it opens /sign-in/mac instead. `phone`:
// that page can send an iPhone back to its app (lib/owner-sign-in/iphone.ts).
// `name`: what the server is called, left out when it cannot be asked now.

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) return Response.json({ error: "not_set_up" }, { status: 503 });
  const face = await convex().query(api.team.server.face, {}).catch(() => null);
  return Response.json(
    { mates: 1, convexUrl, signIn: "password", browser: true, phone: true, ...(face?.name ? { name: face.name } : {}) },
    { headers: { "cache-control": "public, max-age=300" } },
  );
}
