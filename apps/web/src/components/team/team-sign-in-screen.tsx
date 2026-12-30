"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Refused, TeamInput } from "./fields";
import { ProviderMark, providerName } from "./providers";
import { LATER, TeamFrame } from "./team-frame";
import type { ProviderKind } from "./types";

/** The way in for a team: its provider's button, or email and password. With a provider, the password is the admins' and one click away. */
export function TeamSignIn({ server, provider, onProvider, onPassword, error, busy }: { server: string; provider?: { kind: ProviderKind; name: string }; onProvider?: () => void; onPassword: (email: string, password: string) => void; error?: string; busy?: boolean }) {
  const [typing, setTyping] = useState(!provider);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onPassword(email.trim().toLowerCase(), password);
  };
  return (
    <TeamFrame title={server}>
      {typing ? (
        <form onSubmit={submit} className="w-full space-y-2" noValidate>
          <TeamInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" placeholder="Email" autoComplete="username" autoFocus />
          <TeamInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password" aria-invalid={Boolean(error)} placeholder="Password" autoComplete="current-password" />
          <Refused>{error}</Refused>
          <Button type="submit" variant="casuroDark" disabled={busy || !email.trim() || !password} className="w-full rounded-lg">
            {busy ? "One moment" : "Sign in"}
          </Button>
          {provider && (
            <button type="button" onClick={() => setTyping(false)} className={LATER}>
              Back
            </button>
          )}
        </form>
      ) : (
        <div className="w-full space-y-1">
          <Button type="button" variant="outline" onClick={onProvider} disabled={busy} className="w-full gap-2.5 rounded-lg shadow-none">
            {provider && <ProviderMark kind={provider.kind} />}
            Continue with {provider && providerName(provider)}
          </Button>
          <Refused>{error}</Refused>
          <button type="button" onClick={() => setTyping(true)} className={LATER}>
            Admin password
          </button>
        </div>
      )}
    </TeamFrame>
  );
}
