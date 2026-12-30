"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AppRole } from "@/components/apps/types";
import { ROLE_LABELS } from "./roles";

// The one field a person is added with, as share dialogs draw it: the email,
// the role they get and the button sit inside one surface. On a phone the
// role and the button drop below the address.
export function InviteField({
  email,
  role,
  busy,
  onEmail,
  onRole,
  onSubmit,
}: {
  email: string;
  role: AppRole;
  busy: boolean;
  onEmail: (value: string) => void;
  onRole: (value: AppRole) => void;
  onSubmit: () => void;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className="flex flex-col gap-1 rounded-xl border border-casuro-dark/10 bg-background p-1.5 transition-colors focus-within:border-casuro-dark/25 sm:flex-row sm:items-center"
    >
      <input
        type="email"
        value={email}
        onChange={(e) => onEmail(e.target.value)}
        placeholder="name@example.com"
        aria-label="Email address"
        autoComplete="off"
        className="h-9 min-w-0 flex-1 bg-transparent px-2.5 text-[13px] text-casuro-dark outline-none placeholder:text-casuro-dark/40"
      />
      <div className="flex items-center justify-end gap-1">
        <Select value={role} onValueChange={(v) => onRole(v as AppRole)}>
          <SelectTrigger
            aria-label="Role"
            className="h-9 w-auto gap-1.5 rounded-full border-0 bg-transparent px-3 text-[13px] text-casuro-dark/70 shadow-none hover:bg-casuro-muted focus-visible:ring-0 data-[state=open]:bg-casuro-muted"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="member">{ROLE_LABELS.member}</SelectItem>
            <SelectItem value="admin">{ROLE_LABELS.admin}</SelectItem>
          </SelectContent>
        </Select>
        <button
          type="submit"
          disabled={busy || !email.trim()}
          className="h-9 rounded-full bg-casuro-dark px-4 text-[13px] font-medium text-casuro-dark-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {busy ? "Adding…" : "Add"}
        </button>
      </div>
    </form>
  );
}
