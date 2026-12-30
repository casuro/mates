"use client";

import { useState } from "react";
import { useUser } from "@clerk/nextjs";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { Plus } from "@phosphor-icons/react/ssr";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

// Invite to workspace: the quick way in from the sidebar, for an admin
// who wants to add people without opening Settings > Members. A field per
// address, each of which also takes a pasted list. Everyone invited here
// joins as a member; Members is where a role is chosen or changed. The
// mutation (communication/emails/invites.create) refuses anyone who is
// not an admin of the organization.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The addresses in what was typed or pasted into the fields, once each. */
function addresses(fields: string[]): string[] {
  const all = fields.flatMap((field) => field.split(/[\s,;]+/)).map((email) => email.trim().toLowerCase());
  return [...new Set(all.filter((email) => EMAIL.test(email)))];
}

const errorText = (error: unknown) =>
  error instanceof ConvexError && typeof error.data === "string"
    ? error.data
    : error instanceof Error
      ? error.message.replace(/^.*Error: /, "")
      : "Could not send";

export function InviteDialog({
  organizationId,
  open,
  onOpenChange,
}: {
  organizationId: Id<"organizations">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { user } = useUser();
  const me = useQuery(api.core.users.index.getUser, open && user?.id ? { clerkId: user.id } : "skip");
  const invite = useMutation(api.communication.emails.invites.create);
  const [fields, setFields] = useState<string[]>([""]);
  const [sending, setSending] = useState(false);

  const emails = addresses(fields);
  const close = (next: boolean) => {
    if (!next) setFields([""]);
    onOpenChange(next);
  };

  const send = async () => {
    if (!me?._id || emails.length === 0) return;
    setSending(true);
    try {
      const failed: string[] = [];
      for (const email of emails) {
        try {
          await invite({ orgId: organizationId, email, role: "member", invitedByUserId: me._id });
        } catch (error) {
          failed.push(`${email}: ${errorText(error)}`);
        }
      }
      const sent = emails.length - failed.length;
      if (sent > 0) toast.success(sent === 1 ? "Invitation sent" : `${sent} invitations sent`);
      if (failed.length > 0) toast.error("Some invitations were not sent", { description: failed.join("\n") });
      else close(false);
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="gap-0 rounded-2xl p-5 sm:max-w-[420px]">
        <DialogHeader className="space-y-1 text-left">
          <DialogTitle className="text-[17px] leading-6 font-medium text-casuro-dark">Invite to workspace</DialogTitle>
          <DialogDescription className="text-[13px] leading-5 text-casuro-dark/55">
            They will get an email invitation and join as members. You can change a role under Settings, Members.
          </DialogDescription>
        </DialogHeader>

        <form
          className="mt-4"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <label htmlFor="invite-email-0" className="text-[13px] leading-5 font-medium text-casuro-dark">
            Email addresses
          </label>
          <div className="mt-1.5 space-y-2">
            {fields.map((value, index) => (
              <Input
                key={index}
                id={`invite-email-${index}`}
                autoFocus={index === fields.length - 1}
                type="text"
                inputMode="email"
                autoComplete="off"
                value={value}
                onChange={(event) => setFields(fields.map((field, i) => (i === index ? event.target.value : field)))}
                placeholder="Type or paste email addresses"
                aria-label={index === 0 ? undefined : `Email address ${index + 1}`}
                className="h-10 rounded-xl text-[14px] shadow-none"
              />
            ))}
          </div>
          {/* One row under the fields: another address on the left, send on
              the right. The X closes it; a Cancel beside it would be the
              same button twice. */}
          <div className="mt-3 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setFields([...fields, ""])}
              className="flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-1 text-[13px] text-casuro-dark/60 transition-colors hover:text-casuro-dark"
            >
              <Plus className="size-3.5" />
              Add another
            </button>
            <Button
              type="submit"
              variant="casuroDark"
              disabled={sending || emails.length === 0 || !me?._id}
              className="h-9 rounded-full px-4 text-[13px] font-medium"
            >
              {sending ? "Sending..." : emails.length > 1 ? `Send ${emails.length} invitations` : "Send invitation"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
