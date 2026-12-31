"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "../../../convex/_generated/api";
import { FirstStart } from "@/components/team/first-start";
import { TeamSignIn } from "@/components/team/team-sign-in-screen";
import { usePasswordSignIn, useReloadSession } from "@/lib/owner-sign-in/client";
import { refusedMessage } from "@/lib/owner-sign-in/refusals";

/** The way in: the first start while nobody is here, then a password or the team's own provider. */
export function SignInScreen({ redirectTo }: { redirectTo: string; joining?: boolean }) {
  const router = useRouter();
  const signIn = usePasswordSignIn();
  const reload = useReloadSession();
  const face = useQuery(api.team.server.face);
  const refused = useSearchParams()?.get("refused");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (!face) return <main className="min-h-[100dvh] bg-casuro-muted" />;
  if (!face.started) return <FirstStart onDone={() => void reload().then(() => router.replace(redirectTo))} />;

  async function submit(email: string, password: string) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    const why = await signIn(password, email).catch(() => "The server did not answer. Try again.");
    setBusy(false);
    if (why) return setError(why);
    router.replace(redirectTo);
  }

  return (
    <TeamSignIn
      server={face.name}
      provider={face.provider}
      onProvider={() => window.location.assign(`/api/session/provider?return_to=${encodeURIComponent(redirectTo)}`)}
      onPassword={(email, password) => void submit(email, password)}
      error={error ?? (refused ? refusedMessage(refused) : undefined)}
      busy={busy}
    />
  );
}
