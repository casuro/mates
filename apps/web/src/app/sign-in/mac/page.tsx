"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth, useUser } from "@clerk/nextjs";
import { MacSignIn, MacSignInEnd } from "@/components/team/mac-sign-in-screen";
import { TeamFrame } from "@/components/team/team-frame";
import { useJustTyped } from "@/lib/owner-sign-in/client";
import { macAsks } from "@/lib/owner-sign-in/mac";

const AGAIN = "Something went wrong. Try again.";
/** How long the iPhone app has to take its address before the button is there again. */
const TAKEN_MS = 2_000;

// Opened by the Mac app and the iPhone app (convex/team/mac.ts). Somebody signed out sees the way
// in first, as on every page, and then this.
export default function MacSignInPage() {
  const params = useSearchParams();
  const end = params.get("end");
  if (end) return <MacSignInEnd ok={end === "in"} />;
  const asked = macAsks(params);
  if (!asked) return <TeamFrame title="Start again in the app">{null}</TeamFrame>;
  return <LetIn asked={asked} here={`/sign-in/mac?${params}`} />;
}

function LetIn({ asked: { challenge, iphone, back }, here }: { asked: NonNullable<ReturnType<typeof macAsks>>; here: string }) {
  const { user } = useUser();
  const { signOut } = useAuth();
  // Whoever typed their password here a moment ago is not asked again. Somebody
  // signed in from before is: any page could have opened this one.
  const typed = useJustTyped();
  const [busy, setBusy] = useState(typed);
  const [error, setError] = useState<string>();

  async function allow() {
    try {
      const response = await fetch("/api/session/mac", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge }) });
      if (response.status === 401) return window.location.reload(); // signed out meanwhile
      const said = (await response.json().catch(() => null)) as { code?: string; error?: string } | null;
      if (said?.code) {
        window.location.replace(back(said.code));
        // The Mac's address is another page. The iPhone app takes its own and this page stays, so it can be pressed again.
        if (iphone) setTimeout(() => setBusy(false), TAKEN_MS);
        return;
      } else setError(said?.error ?? AGAIN);
    } catch {
      setError(AGAIN);
    }
    setBusy(false);
  }

  const straightIn = useEffectEvent(() => void allow());
  const went = useRef(false);
  useEffect(() => {
    if (!typed || went.current) return;
    went.current = true;
    straightIn();
  }, [typed]);

  if (typed && busy) return <TeamFrame title="One moment">{null}</TeamFrame>;
  return (
    <MacSignIn
      name={user?.fullName || user?.primaryEmailAddress?.emailAddress || "me"}
      iphone={iphone}
      busy={busy}
      error={error}
      onAllow={() => {
        setBusy(true);
        setError(undefined);
        void allow();
      }}
      onOther={() => void signOut({ redirectUrl: here })}
    />
  );
}
