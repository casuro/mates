"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import { SettingsPage } from "@/components/settings/kit";
import { returnAddress } from "@/components/team/addresses";
import { SignInPanel } from "@/components/team/sign-in-panel";
import type { SignInWay } from "@/components/team/types";
import { refusalOf, useProvider } from "@/components/team/use-provider";

// Settings > Sign-in: how the people of this server get in.
export default function SignInSettingsPage() {
  const current = useQuery(api.team.provider.current);
  return <SettingsPage title="Sign-in">{current && <SignInSettings current={current} />}</SettingsPage>;
}

function SignInSettings({ current }: { current: NonNullable<ReturnType<typeof useQuery<typeof api.team.provider.current>>> }) {
  const save = useMutation(api.team.provider.save);
  const [way, setWay] = useState<SignInWay | null>(null);
  const [domain, setDomain] = useState<string | null>(null);
  const { form, changed, passed, discard } = useProvider(current.draft && { ...current.draft, secret: "" });
  const nextWay = way ?? current.way;
  const nextDomain = domain ?? current.domain;
  // A provider that was tried before, and not touched since, may be switched back on.
  const untried = nextWay === "provider" && (changed || !current.secretSaved) && !passed;
  const same = nextWay === current.way && nextDomain === current.domain && (nextWay === "password" || !changed);

  const submit = () =>
    void save({ way: nextWay, testId: nextWay === "provider" ? passed : undefined, domain: nextDomain }).then(
      () => {
        setWay(null);
        setDomain(null);
        discard();
        toast.success("Saved");
      },
      (error: unknown) => void toast.error(refusalOf(error)),
    );

  return (
    <SignInPanel
      way={nextWay}
      onWay={setWay}
      {...form}
      returnAddress={returnAddress()}
      secretSaved={current.secretSaved && form.draft.kind === current.draft?.kind}
      domain={nextDomain}
      onDomain={setDomain}
      save={same ? "none" : untried ? "untried" : "ready"}
      onSave={submit}
    />
  );
}
