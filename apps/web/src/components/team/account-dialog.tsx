"use client";

import { useState, type FormEvent } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useProfile } from "@/lib/owner-sign-in/client";
import { Field, Refused, TeamInput } from "./fields";
import { PASSWORD_MIN } from "./setup-screens";
import { sendSession } from "./use-provider";

/** One's own name and password. Another password signs out every other device. */
export function AccountDialog() {
  const { name, open, setOpen } = useProfile();
  const face = useQuery(api.team.server.face, open ? {} : "skip");
  const admin = useQuery(api.team.server.mine, open ? {} : "skip");
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined} className="gap-4 rounded-2xl p-5 sm:max-w-[360px]">
        <DialogTitle className="text-[17px] leading-6 font-medium text-casuro-dark">Your account</DialogTitle>
        {/* With the team's own provider only an admin has a password. */}
        <AccountForm before={name} hasPassword={face?.way === "password" || Boolean(admin)} />
      </DialogContent>
    </Dialog>
  );
}

function AccountForm({ before, hasPassword }: { before: string; hasPassword: boolean }) {
  const [name, setName] = useState(before);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const renamed = name.trim() !== before;
  const passwords = current !== "" || next !== "";
  const ready = name.trim() !== "" && (renamed || passwords) && (!passwords || (current !== "" && next.length >= PASSWORD_MIN));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const refused = (passwords ? await sendSession("/account", { current, next }) : null) ?? (renamed ? await sendSession("/account", { name: name.trim() }) : null);
    setBusy(false);
    setError(refused ?? undefined);
    if (refused) return;
    // The name is drawn all over the page, from the session.
    window.location.reload();
  }

  return (
    <form onSubmit={submit} className="space-y-3.5" noValidate>
      <Field label="Name">{(id) => <TeamInput id={id} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />}</Field>
      {hasPassword && (
        <>
          <Field label="Current password">{(id) => <TeamInput id={id} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />}</Field>
          <Field label="New password">
            {(id) => <TeamInput id={id} type="password" value={next} onChange={(e) => setNext(e.target.value)} placeholder={`${PASSWORD_MIN} characters or more`} autoComplete="new-password" />}
          </Field>
        </>
      )}
      <Refused>{error}</Refused>
      <Button type="submit" variant="casuroDark" disabled={busy || !ready} className="w-full rounded-lg">
        {busy ? "One moment" : "Save"}
      </Button>
    </form>
  );
}
