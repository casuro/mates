"use client";

import { useState, type FormEvent } from "react";
import { X } from "@phosphor-icons/react/ssr";
import { Button } from "@/components/ui/button";
import { SITE_NAME } from "@/lib/site";
import { CopyButton, Refused, TeamInput } from "./fields";
import { ProviderForm } from "./provider-form";
import { RoleSelect } from "./role-select";
import { LATER, TeamFrame } from "./team-frame";
import type { ProviderDraft, ProviderTest, SignInWay, TeamInvite, TeamRole } from "./types";
import { WayChoice } from "./way-choice";

// The first start of an own server, one page after the other: the password
// the setup step showed, the admin's own account, the server's name, how the
// team signs in, and who is invited.

export const PASSWORD_MIN = 12;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GO = "w-full rounded-lg";
const sent = (act: () => void) => (event: FormEvent) => {
  event.preventDefault();
  act();
};

export function OneTimePasswordScreen({ onSubmit, error, busy }: { onSubmit: (password: string) => void; error?: string; busy?: boolean }) {
  const [password, setPassword] = useState("");
  return (
    <TeamFrame title={SITE_NAME}>
      <form onSubmit={sent(() => onSubmit(password.trim()))} className="w-full space-y-2" noValidate>
        <TeamInput value={password} onChange={(e) => setPassword(e.target.value)} aria-label="One-time password" aria-invalid={Boolean(error)} placeholder="One-time password" autoComplete="one-time-code" spellCheck={false} autoCapitalize="none" autoFocus />
        <Refused>{error}</Refused>
        <Button type="submit" variant="casuroDark" disabled={busy || !password.trim()} className={GO}>
          {busy ? "One moment" : "Continue"}
        </Button>
      </form>
    </TeamFrame>
  );
}

/** A person's own account. `email` given: they came by an invitation, which is for that address alone. */
export function AccountScreen({ title = "Your account", email: invited, onSubmit, error, busy }: { title?: string; email?: string; onSubmit: (account: { name: string; email: string; password: string }) => void; error?: string; busy?: boolean }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState(invited ?? "");
  const [password, setPassword] = useState("");
  const short = password.length > 0 && password.length < PASSWORD_MIN;
  const ready = name.trim() && EMAIL.test(email.trim()) && password.length >= PASSWORD_MIN;
  return (
    <TeamFrame title={title}>
      <form onSubmit={sent(() => onSubmit({ name: name.trim(), email: email.trim().toLowerCase(), password }))} className="w-full space-y-2" noValidate>
        <TeamInput value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" placeholder="Name" autoComplete="name" autoFocus />
        <TeamInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} readOnly={invited !== undefined} aria-label="Email" placeholder="Email" autoComplete="username" className={invited !== undefined ? "bg-transparent text-casuro-dark/60" : undefined} />
        <TeamInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password" placeholder={`Password, ${PASSWORD_MIN} characters or more`} autoComplete="new-password" />
        <Refused>{error ?? (short ? `${PASSWORD_MIN - password.length} more to go` : undefined)}</Refused>
        <Button type="submit" variant="casuroDark" disabled={busy || !ready} className={GO}>
          {busy ? "One moment" : invited === undefined ? "Continue" : "Join"}
        </Button>
      </form>
    </TeamFrame>
  );
}

export function ServerNameScreen({ name: before = "", onSubmit, busy }: { name?: string; onSubmit: (name: string) => void; busy?: boolean }) {
  const [name, setName] = useState(before);
  return (
    <TeamFrame title="Name your server">
      <form onSubmit={sent(() => onSubmit(name.trim()))} className="w-full space-y-2" noValidate>
        <TeamInput value={name} onChange={(e) => setName(e.target.value)} aria-label="Server name" placeholder="Acme" maxLength={40} autoFocus />
        <Button type="submit" variant="casuroDark" disabled={busy || !name.trim()} className={GO}>
          {busy ? "One moment" : "Continue"}
        </Button>
      </form>
    </TeamFrame>
  );
}

export function TeamSignInScreen({
  way,
  onWay,
  draft,
  onDraft,
  returnAddress,
  test,
  onTest,
  onContinue,
  onLater,
}: {
  way: SignInWay;
  onWay: (way: SignInWay) => void;
  draft: ProviderDraft;
  onDraft: (draft: ProviderDraft) => void;
  returnAddress: string;
  test: ProviderTest;
  onTest: () => void;
  onContinue: () => void;
  onLater: () => void;
}) {
  return (
    <TeamFrame title="How will your team sign in?" wide>
      <div className="w-full space-y-4">
        <WayChoice way={way} onChange={onWay} />
        {way === "provider" && <ProviderForm draft={draft} onChange={onDraft} returnAddress={returnAddress} test={test} onTest={onTest} />}
        <div className="space-y-1">
          <Button type="button" variant="casuroDark" onClick={onContinue} disabled={way === "provider" && test.state !== "passed"} className={GO}>
            {way === "provider" ? "Turn on" : "Continue"}
          </Button>
          {/* Email and password is what there is already: going on with it is leaving it for later. */}
          {way === "provider" && (
            <button type="button" onClick={onLater} className={LATER}>
              Later
            </button>
          )}
        </div>
      </div>
    </TeamFrame>
  );
}

/** One address and its role; what it makes is a link to pass on. */
export function InviteForm({ onInvite, error, busy }: { onInvite: (email: string, role: TeamRole) => void; error?: string; busy?: boolean }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TeamRole>("member");
  return (
    <form
      onSubmit={sent(() => {
        onInvite(email.trim().toLowerCase(), role);
        setEmail("");
      })}
      className="space-y-2"
      noValidate
    >
      <div className="flex gap-2">
        <TeamInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" placeholder="Email" autoComplete="off" autoFocus className="flex-1" />
        <RoleSelect value={role} onChange={setRole} label="Role" />
        <Button type="submit" variant="casuroDark" disabled={busy || !EMAIL.test(email.trim())} className="rounded-lg px-4">
          Create link
        </Button>
      </div>
      <Refused>{error}</Refused>
    </form>
  );
}

/** Who has been invited, each with the link that is theirs alone. */
export function InviteList({ invites, linkOf, onRemove }: { invites: TeamInvite[]; linkOf: (invite: TeamInvite) => string; onRemove: (invite: TeamInvite) => void }) {
  if (!invites.length) return null;
  return (
    <ul className="divide-y divide-casuro-dark/8 overflow-hidden rounded-xl border border-casuro-dark/10 bg-background">
      {invites.map((invite) => (
        <li key={invite.id} className="flex h-11 items-center gap-1 pr-1.5 pl-4">
          <span className="min-w-0 flex-1 truncate text-[13px] text-casuro-dark">{invite.email}</span>
          {invite.role === "admin" && <span className="mr-1 text-[13px] text-casuro-dark/55">Admin</span>}
          <CopyButton text={linkOf(invite)} label="Copy link" />
          <button type="button" onClick={() => onRemove(invite)} aria-label={`Take back the invitation to ${invite.email}`} className="grid size-7 cursor-pointer place-items-center rounded-md text-casuro-dark/45 transition-colors hover:bg-casuro-dark/6 hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/20 focus-visible:outline-none">
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function InvitePeopleScreen({ invites, linkOf, onInvite, onRemove, onDone, error }: { invites: TeamInvite[]; linkOf: (invite: TeamInvite) => string; onInvite: (email: string, role: TeamRole) => void; onRemove: (invite: TeamInvite) => void; onDone: () => void; error?: string }) {
  return (
    <TeamFrame title="Invite people" wide>
      <div className="w-full space-y-3">
        <InviteForm onInvite={onInvite} error={error} />
        <InviteList invites={invites} linkOf={linkOf} onRemove={onRemove} />
        {invites.length ? (
          <Button type="button" variant="casuroDark" onClick={onDone} className={GO}>
            Done
          </Button>
        ) : (
          <button type="button" onClick={onDone} className={LATER}>
            Later
          </button>
        )}
      </div>
    </TeamFrame>
  );
}
