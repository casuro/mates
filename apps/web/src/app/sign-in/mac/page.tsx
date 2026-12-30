"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth, useUser } from "@clerk/nextjs";
import { MacSignIn, MacSignInEnd } from "@/components/team/mac-sign-in-screen";
import { TeamFrame } from "@/components/team/team-frame";
import { macAsks } from "@/lib/owner-sign-in/mac";

const AGAIN = "Something went wrong. Try again.";

// Opened by the Mac app (convex/team/mac.ts). Somebody signed out sees the way
// in first, as on every page, and then this.
export default function MacSignInPage() {
  const params = useSearchParams();
  const { user } = useUser();
  const { signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const end = params.get("end");
  if (end) return <MacSignInEnd ok={end === "in"} />;
  const asked = macAsks(params);
  if (!asked) return <TeamFrame title="Start again in the app">{null}</TeamFrame>;

  async function allow({ challenge, back }: NonNullable<typeof asked>) {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch("/api/session/mac", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge }) });
      if (response.status === 401) return window.location.reload(); // signed out meanwhile
      const said = (await response.json().catch(() => null)) as { code?: string; error?: string } | null;
      if (said?.code) return window.location.replace(back(said.code));
      setError(said?.error ?? AGAIN);
    } catch {
      setError(AGAIN);
    }
    setBusy(false);
  }

  return (
    <MacSignIn
      name={user?.fullName || user?.primaryEmailAddress?.emailAddress || "me"}
      busy={busy}
      error={error}
      onAllow={() => void allow(asked)}
      onOther={() => void signOut({ redirectUrl: `/sign-in/mac?${params}` })}
    />
  );
}
