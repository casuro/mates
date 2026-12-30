"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { MagnifyingGlass } from "@phosphor-icons/react/ssr";
import { api } from "../../../../convex/_generated/api";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage, looksLikeEmail } from "@/components/apps/logic";
import type { AppMember, AppRecord, AppRole } from "@/components/apps/types";
import { asAppId, type MemberId } from "@/components/apps/use-app";
import { InviteField } from "@/components/apps/back/people/invite-field";
import { PersonRow } from "@/components/apps/back/people/person-row";

// Who may open the app besides its managers:
// people added by email, as admin or member. The app
// learns the role from the gateway's header; what each role may do inside
// it is the app's own business.

// Past this many people a filter over the list earns its place.
const FILTER_FROM = 8;

export function PeoplePanel({ app }: { app: AppRecord }) {
  const appId = asAppId(app._id);
  const members = useQuery(api.microApps.members.listMembers, { appId }) as AppMember[] | undefined;
  const invite = useMutation(api.microApps.members.invite);
  const removeMember = useMutation(api.microApps.members.removeMember);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AppRole>("member");
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const submit = async () => {
    const address = email.trim().toLowerCase();
    if (!looksLikeEmail(address)) {
      toast.error("Enter an email address.");
      return;
    }
    setInviting(true);
    try {
      await invite({ appId, email: address, role });
      setEmail("");
      toast.success(`${address} can open the app`);
    } catch (e) {
      toast.error(errorMessage(e, "Could not add them."));
    } finally {
      setInviting(false);
    }
  };

  const remove = async (member: AppMember) => {
    setRemoving(member._id);
    try {
      await removeMember({ appId, memberId: member._id as MemberId });
    } catch (e) {
      toast.error(errorMessage(e, "Could not remove them."));
    } finally {
      setRemoving(null);
    }
  };

  const needle = filter.trim().toLowerCase();
  const shown = members?.filter((m) => !needle || m.email.includes(needle));
  const joined = shown?.filter((m) => m.joined) ?? [];
  const waiting = shown?.filter((m) => !m.joined) ?? [];

  return (
    <div className="flex w-full flex-col gap-8">
      <section className="flex flex-col gap-2">
        <InviteField
          email={email}
          role={role}
          busy={inviting}
          onEmail={setEmail}
          onRole={setRole}
          onSubmit={() => void submit()}
        />
        <p className="px-1 text-[12px] text-casuro-dark/55">Your workspace&apos;s members can open it already.</p>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 px-1">
          <h3 className="font-mono text-[11px] leading-4 text-casuro-dark/75">
            People
            {members && members.length > 0 && (
              <span className="ml-2 text-casuro-dark/50">{members.length}</span>
            )}
          </h3>
          {members && members.length > FILTER_FROM && (
            <label className="flex h-8 w-full max-w-[200px] items-center gap-1.5 rounded-full bg-casuro-muted px-3">
              <MagnifyingGlass className="size-3.5 shrink-0 text-casuro-dark/45" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Find"
                aria-label="Find a person"
                className="min-w-0 flex-1 bg-transparent text-[12px] text-casuro-dark outline-none placeholder:text-casuro-dark/40"
              />
            </label>
          )}
        </div>

        {members === undefined ? (
          <div className="flex flex-col gap-2 px-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 py-1.5">
                <Skeleton className="size-8 rounded-full" />
                <Skeleton className="h-3.5 w-48" />
              </div>
            ))}
          </div>
        ) : members.length === 0 ? (
          <p className="px-1 text-[13px] text-casuro-dark/55">No one added yet.</p>
        ) : joined.length + waiting.length === 0 ? (
          <p className="px-1 text-[13px] text-casuro-dark/55">No one matches.</p>
        ) : (
          <div className="flex flex-col gap-5">
            <PeopleGroup label="Signed in" people={joined} removing={removing} onRemove={remove} />
            <PeopleGroup label="Not signed in yet" people={waiting} removing={removing} onRemove={remove} />
          </div>
        )}
      </section>
    </div>
  );
}

// One part of the list, named and counted; drawn only when it has people.
function PeopleGroup({
  label,
  people,
  removing,
  onRemove,
}: {
  label: string;
  people: AppMember[];
  removing: string | null;
  onRemove: (member: AppMember) => Promise<void>;
}) {
  if (people.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="px-1 font-mono text-[11px] text-casuro-dark/75">
        {label} <span className="tabular-nums">{people.length}</span>
      </p>
      <ul className="flex flex-col">
        {people.map((m) => (
          <PersonRow key={m._id} member={m} removing={removing === m._id} onRemove={() => void onRemove(m)} />
        ))}
      </ul>
    </div>
  );
}
