"use client";

import { Check } from "@phosphor-icons/react/ssr";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CopyLine, Field, Refused, TeamInput } from "./fields";
import { PROVIDERS, PROVIDER_KINDS, ProviderMark } from "./providers";
import type { ProviderDraft, ProviderTest } from "./types";

/** Whether there is enough to try it with. */
export const canTest = (draft: ProviderDraft, secretSaved = false) =>
  Boolean(draft.clientId.trim() && (draft.secret || secretSaved) && (!PROVIDERS[draft.kind].where || draft.where.trim()) && (draft.kind !== "oidc" || draft.name.trim()));

/** Which provider, and what it gave the admin. The secret goes in and never comes back. */
export function ProviderForm({
  draft,
  onChange,
  returnAddress,
  secretSaved = false,
  test,
  onTest,
}: {
  draft: ProviderDraft;
  onChange: (draft: ProviderDraft) => void;
  returnAddress: string;
  secretSaved?: boolean;
  test: ProviderTest;
  onTest: () => void;
}) {
  const { where } = PROVIDERS[draft.kind];
  const set = (change: Partial<ProviderDraft>) => onChange({ ...draft, ...change });
  return (
    <div className="space-y-3.5">
      <div role="radiogroup" aria-label="Provider" className="grid grid-cols-4 gap-1.5">
        {PROVIDER_KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            role="radio"
            aria-checked={draft.kind === kind}
            onClick={() => set({ kind, where: "" })}
            className={cn(
              "flex h-16 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border bg-background text-[12px] text-casuro-dark transition-colors focus-visible:ring-2 focus-visible:ring-casuro-dark/20 focus-visible:outline-none",
              draft.kind === kind ? "border-casuro-dark" : "border-casuro-dark/10 hover:border-casuro-dark/25",
            )}
          >
            <ProviderMark kind={kind} className="size-[18px]" />
            {PROVIDERS[kind].name}
          </button>
        ))}
      </div>
      <Field label="Return address">{() => <CopyLine text={returnAddress} label="Return address" />}</Field>
      {draft.kind === "oidc" && (
        <Field label="Name on the button">{(id) => <TeamInput id={id} value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="Acme ID" maxLength={30} />}</Field>
      )}
      {where && (
        <Field label={where.label}>
          {(id) => <TeamInput id={id} value={draft.where} onChange={(e) => set({ where: e.target.value })} placeholder={where.placeholder} spellCheck={false} autoCapitalize="none" />}
        </Field>
      )}
      <Field label="Client ID">{(id) => <TeamInput id={id} value={draft.clientId} onChange={(e) => set({ clientId: e.target.value })} spellCheck={false} autoComplete="off" />}</Field>
      <Field label="Client secret">
        {(id) => <TeamInput id={id} type="password" value={draft.secret} onChange={(e) => set({ secret: e.target.value })} placeholder={secretSaved ? "Saved" : undefined} autoComplete="new-password" />}
      </Field>
      <div className="flex min-h-9 items-center gap-3">
        <Button type="button" variant="outline" onClick={onTest} disabled={test.state === "testing" || !canTest(draft, secretSaved)} className="h-9 rounded-lg px-4 text-[13px] shadow-none">
          {test.state === "testing" ? "Testing" : "Test"}
        </Button>
        {test.state === "passed" && (
          <p role="status" className="flex min-w-0 items-center gap-1.5 text-[13px] text-casuro-dark">
            <Check className="size-4 shrink-0" />
            <span className="truncate">{test.as}</span>
          </p>
        )}
        {test.state === "failed" && <Refused>{test.why}</Refused>}
      </div>
    </div>
  );
}
