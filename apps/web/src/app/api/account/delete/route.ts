import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { ConvexError } from "convex/values";
import { api } from "../../../../../convex/_generated/api";
import { convexAsCaller } from "@/lib/flue/proxy";

// Deleting the signed-in person's account here, for the iPhone app's
// Account screen (App Store guideline 5.1.1(v)): their data, as themselves
// (core/users/deletion.ts deleteMine, which refuses with the reason while
// they are a team's only owner or on a paid plan). The Clerk login is
// left alone: a Clerk application can sign people in to more than
// one service, and their account there would go with it. The app signs out after this.
//
// Answers 200 { ok: true }, 409 { error } when the deletion is refused (the
// error is said to the person), 401 signed out. Asking again after a
// deletion answers 200.

export const dynamic = "force-dynamic";

export async function POST() {
  const { userId } = await auth();
  const convex = await convexAsCaller();
  if (!userId || !convex) return NextResponse.json({ error: "Sign in again to delete your account." }, { status: 401 });

  try {
    await convex.mutation(api.core.users.deletion.deleteMine, {});
  } catch (error) {
    const message = error instanceof ConvexError ? String(error.data) : "";
    // Already deleted, by an earlier try whose answer was lost.
    if (!message.startsWith("User not found")) {
      return NextResponse.json(
        { error: message || "Your account could not be deleted. Try again." },
        { status: message ? 409 : 500 },
      );
    }
  }
  return NextResponse.json({ ok: true });
}
