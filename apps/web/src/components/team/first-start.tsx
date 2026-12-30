"use client";

import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { AccountScreen, InvitePeopleScreen, OneTimePasswordScreen, ServerNameScreen, TeamSignInScreen } from "./setup-screens";
import type { SignInWay } from "./types";
import { usePeople } from "./use-people";
import { refusalOf, sendSession, useProvider } from "./use-provider";
import { returnAddress } from "./addresses";

/** A server nobody is on yet: the one-time password, then the first admin's account. */
export function FirstStart({ onDone }: { onDone: () => void }) {
  const [oneTime, setOneTime] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const send = async (body: Record<string, string>, then: () => void) => {
    setBusy(true);
    const refused = await sendSession("/first", body);
    setBusy(false);
    setError(refused ?? undefined);
    if (!refused) then();
  };
  if (oneTime === null) return <OneTimePasswordScreen error={error} busy={busy} onSubmit={(password) => void send({ oneTime: password }, () => setOneTime(password))} />;
  return <AccountScreen error={error} busy={busy} onSubmit={(account) => void send({ oneTime, ...account }, onDone)} />;
}

/** The rest of the first start, for the admin who has just made their account; the app for everybody else. */
export function FirstStartGate({ children }: { children: ReactNode }) {
  const mine = useQuery(api.team.server.mine);
  // Not drawn before it is known, or the app shows for a moment under the first screen.
  if (mine === undefined) return null;
  if (!mine?.step) return <>{children}</>;
  if (mine.step === "name") return <NameStep />;
  return mine.step === "way" ? <WayStep /> : <PeopleStep />;
}

/** Runs one change, and says when it was refused. */
const tried = (work: Promise<unknown>) => work.catch((error: unknown) => void toast.error(refusalOf(error)));

function NameStep() {
  const rename = useMutation(api.team.server.rename);
  const goTo = useMutation(api.team.server.goTo);
  return <ServerNameScreen onSubmit={(name) => void tried(rename({ name }).then(() => goTo({ step: "way" })))} />;
}

function WayStep() {
  const goTo = useMutation(api.team.server.goTo);
  const save = useMutation(api.team.provider.save);
  const [way, setWay] = useState<SignInWay>("password");
  const { form, passed } = useProvider();
  const next = () => goTo({ step: "people" });
  return (
    <TeamSignInScreen
      way={way}
      onWay={setWay}
      {...form}
      returnAddress={returnAddress()}
      onContinue={() => void tried(way === "provider" ? save({ way, testId: passed }).then(next) : next())}
      onLater={() => void tried(next())}
    />
  );
}

function PeopleStep() {
  const goTo = useMutation(api.team.server.goTo);
  const { people, linkOf, invite, remove, error } = usePeople();
  return (
    <InvitePeopleScreen
      invites={people.filter((person) => person.invited)}
      linkOf={({ id }) => linkOf(id)}
      onInvite={invite}
      onRemove={({ id }) => remove(id)}
      error={error}
      onDone={() => void tried(goTo({}))}
    />
  );
}
