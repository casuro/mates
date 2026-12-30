"use client";

import { useState } from "react";
import { CaretDown, Check } from "@phosphor-icons/react/ssr";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SettingsCard, SettingsSearch } from "@/components/settings/kit";
import { CopyButton } from "./fields";
import { InviteForm, InviteList } from "./setup-screens";
import type { TeamPerson, TeamRole } from "./types";

const ROLES: { role: TeamRole; name: string }[] = [
  { role: "admin", name: "Admin" },
  { role: "member", name: "Member" },
];
const ITEM = "cursor-pointer rounded-lg text-[13px]";

/** Settings > Members of an own server. */
export function MembersPanel({
  people,
  linkOf,
  passwords,
  onInvite,
  error,
  onRole,
  onPasswordLink,
  onRemove,
}: {
  people: TeamPerson[];
  /** The link of an invitation. */
  linkOf: (id: string) => string;
  /** Whether members sign in with a password, so that an admin can make a link for a new one. */
  passwords: boolean;
  onInvite: (email: string, role: TeamRole) => void;
  /** What was wrong with the last invitation. */
  error?: string;
  onRole: (person: TeamPerson, role: TeamRole) => void;
  onPasswordLink: (person: TeamPerson) => void;
  onRemove: (person: TeamPerson) => void;
}) {
  const [search, setSearch] = useState("");
  const [inviting, setInviting] = useState(false);
  const [made, setMade] = useState<string[]>([]);
  const [leaving, setLeaving] = useState<TeamPerson | null>(null);
  const wanted = search.trim().toLowerCase();
  const shown = people.filter(({ name, email }) => `${name} ${email}`.toLowerCase().includes(wanted));

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-3">
        <SettingsSearch value={search} onChange={setSearch} label="Search members" />
        <Button variant="casuroDark" onClick={() => setInviting(true)} className="h-8 shrink-0 rounded-lg px-3.5 text-[13px]">
          Invite people
        </Button>
      </div>
      <SettingsCard>
        {shown.map((person) => (
          <div key={person.id} className="flex h-14 items-center gap-3 pr-3 pl-4">
            <Avatar className="size-8">
              <AvatarImage src={person.imageUrl} />
              <AvatarFallback className="bg-casuro-muted text-[12px] text-casuro-dark/70">{(person.name || person.email).slice(0, 1).toUpperCase()}</AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] leading-5 font-medium text-casuro-dark">{person.name || person.email}</div>
              <div className="truncate text-[13px] leading-[18px] text-casuro-dark/55">{person.invited ? "Invited" : person.email}</div>
            </div>
            {person.invited && <CopyButton text={linkOf(person.id)} label="Copy link" />}
            <DropdownMenu>
              <DropdownMenuTrigger disabled={person.you || person.first} className="flex h-8 w-[104px] shrink-0 cursor-pointer items-center justify-between rounded-lg px-3 text-[13px] text-casuro-dark transition-colors hover:bg-casuro-muted focus-visible:ring-2 focus-visible:ring-casuro-dark/20 focus-visible:outline-none disabled:cursor-default disabled:hover:bg-transparent">
                {person.role === "admin" ? "Admin" : "Member"}
                {!person.you && !person.first && <CaretDown className="size-3 text-casuro-dark/50" />}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48 rounded-xl">
                {ROLES.map(({ role, name }) => (
                  <DropdownMenuItem key={role} onSelect={() => onRole(person, role)} className={ITEM}>
                    <span className="flex-1">{name}</span>
                    {person.role === role && <Check className="size-3.5" />}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                {passwords && !person.invited && (
                  <DropdownMenuItem onSelect={() => onPasswordLink(person)} className={ITEM}>
                    Copy new password link
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => (person.invited ? onRemove(person) : setLeaving(person))} className={`${ITEM} text-destructive focus:text-destructive`}>
                  {person.invited ? "Take back invitation" : "Remove"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ))}
        {!shown.length && <div className="px-4 py-6 text-center text-[13px] text-casuro-dark/55">Nobody found</div>}
      </SettingsCard>

      <Dialog
        open={inviting}
        onOpenChange={(open) => {
          setInviting(open);
          if (!open) setMade([]);
        }}
      >
        <DialogContent aria-describedby={undefined} className="gap-4 rounded-2xl p-5 sm:max-w-[420px]">
          <DialogTitle className="text-[17px] leading-6 font-medium text-casuro-dark">Invite people</DialogTitle>
          <InviteForm
            error={error}
            onInvite={(email, role) => {
              onInvite(email, role);
              setMade((was) => [email, ...was.filter((one) => one !== email)]);
            }}
          />
          {/* Only those invited since this was opened, once they are there. */}
          <InviteList invites={made.flatMap((email) => people.filter((person) => person.invited && person.email === email))} linkOf={({ id }) => linkOf(id)} onRemove={({ id }) => people.filter((person) => person.id === id).forEach((person) => onRemove(person))} />
        </DialogContent>
      </Dialog>

      <AlertDialog open={leaving !== null} onOpenChange={(open) => !open && setLeaving(null)}>
        <AlertDialogContent className="rounded-2xl p-5 sm:max-w-[380px]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[17px] leading-6 font-medium">Remove {leaving?.name}?</AlertDialogTitle>
            <AlertDialogDescription className="text-[13px] leading-5">They are signed out everywhere, and their mates stop.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-9 rounded-lg text-[13px] shadow-none">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => leaving && onRemove(leaving)} className="h-9 rounded-lg bg-destructive text-[13px] text-white hover:bg-destructive/90">
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
