import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { api } from "../../../../../../convex/_generated/api";

function baseUrl(): string {
  return process.env.NEXT_PUBLIC_BASE_APP_URL || "/";
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  // The request names the host behind CloudFront, not the one the person is at.
  const here = process.env.NEXT_PUBLIC_BASE_APP_URL || _req.url;
  const { token } = await params;
  if (!token || token.length < 8) {
    return NextResponse.redirect(
      new URL("/auth/invitation/error?reason=invalid_token", here)
    );
  }

  const { userId, getToken } = await auth();
  if (!userId) {
    return NextResponse.redirect(
      new URL(
        `/sign-in?return_to=/auth/invitation/${encodeURIComponent(token)}`,
        here
      )
    );
  }

  const convexToken = await getToken({ template: "convex" });
  if (!convexToken) {
    return NextResponse.redirect(
      new URL("/auth/invitation/error?reason=no_convex_token", here)
    );
  }

  const convex = new ConvexHttpClient(process.env.NEXT_PUBLIC_CONVEX_URL!);
  convex.setAuth(convexToken);

  try {
    const orgId = (await convex.action(
      api.communication.emails.invites.acceptWithAuth,
      {
        token,
      }
    )) as string;
    const url = new URL(baseUrl(), here);
    const res = NextResponse.redirect(url);

    // Set cookies in Route Handler (this is allowed)
    res.cookies.set("convex_org_id", encodeURIComponent(orgId), {
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    res.cookies.set("org_recently_activated", "1", { path: "/", maxAge: 5 });

    return res;
  } catch (err) {
    // What the person was told, or the kind of failure: Convex's message can repeat the arguments, the token among them.
    console.error("[invitation] not accepted:", err instanceof ConvexError ? err.data : err instanceof Error ? err.name : "unknown");
    return NextResponse.redirect(
      new URL("/auth/invitation/error?reason=accept_failed", here)
    );
  }
}
