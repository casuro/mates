"use client";

import { useState, type FormEvent } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { joined } from "./addresses";
import { Refused, TeamInput } from "./fields";
import { ProviderMark, providerName } from "./providers";
import { AccountScreen, PASSWORD_MIN } from "./setup-screens";
import { TeamFrame } from "./team-frame";
import { sendSession } from "./use-provider";

// What an invitation and a new-password link open. Signed in, the whole page
// is loaded anew, so that nothing of whoever was signed in before is left.

const enter = (path = "/") => window.location.replace(path);

function Over() {
  return (
    <TeamFrame title="This link is no longer good">
      <p className="text-center text-[14px] leading-5 text-casuro-dark/60">Ask an admin for a new one.</p>
    </TeamFrame>
  );
}

function useSend(path: string, then: () => string = () => "/") {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const send = async (body: Record<string, string>) => {
    setBusy(true);
    const refused = await sendSession(path, body);
    setError(refused ?? undefined);
    if (refused) setBusy(false);
    else enter(then());
  };
  return { error, busy, send };
}

export function JoinPage({ token }: { token: string }) {
  const link = useQuery(api.team.people.link, { token, purpose: "invite" });
  const face = useQuery(api.team.server.face);
  const { error, busy, send } = useSend("/join", joined);
  // The invitation is used up as the page goes on, which is not "over".
  if (busy && !link) return null;
  if (link === undefined || face === undefined) return null;
  if (link === null) return <Over />;
  const title = `Join ${link.server}`;
  if (!face.provider) return <AccountScreen title={title} email={link.email} error={error} busy={busy} onSubmit={({ name, password }) => void send({ token, name, password })} />;
  return (
    <TeamFrame title={title}>
      <Button asChild variant="outline" className="w-full gap-2.5 rounded-lg shadow-none">
        <a href={`/api/session/provider?join=${encodeURIComponent(token)}`}>
          <ProviderMark kind={face.provider.kind} />
          Continue with {providerName(face.provider)}
        </a>
      </Button>
    </TeamFrame>
  );
}

export function NewPasswordPage({ token }: { token: string }) {
  const link = useQuery(api.team.people.link, { token, purpose: "password" });
  const { error, busy, send } = useSend("/new-password");
  const [password, setPassword] = useState("");
  if (busy && !link) return null;
  if (link === undefined) return null;
  if (link === null) return <Over />;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send({ token, password });
  };
  return (
    <TeamFrame title="New password">
      <form onSubmit={submit} className="w-full space-y-2" noValidate>
        <TeamInput type="email" value={link.email} readOnly aria-label="Email" autoComplete="username" className="bg-transparent text-casuro-dark/60" />
        <TeamInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="New password" aria-invalid={Boolean(error)} placeholder={`${PASSWORD_MIN} characters or more`} autoComplete="new-password" autoFocus />
        <Refused>{error}</Refused>
        <Button type="submit" variant="casuroDark" disabled={busy || password.length < PASSWORD_MIN} className="w-full rounded-lg">
          {busy ? "One moment" : "Save"}
        </Button>
      </form>
    </TeamFrame>
  );
}
