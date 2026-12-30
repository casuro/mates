"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings/kit";
import { ProviderForm } from "./provider-form";
import type { ProviderDraft, ProviderTest, SignInWay } from "./types";
import { WayChoice } from "./way-choice";

/** Settings > Sign-in of an own server. A change of the provider is tried before it is saved. */
export function SignInPanel({
  way,
  onWay,
  draft,
  onDraft,
  returnAddress,
  secretSaved,
  test,
  onTest,
  domain,
  onDomain,
  save,
  onSave,
}: {
  way: SignInWay;
  onWay: (way: SignInWay) => void;
  draft: ProviderDraft;
  onDraft: (draft: ProviderDraft) => void;
  returnAddress: string;
  secretSaved: boolean;
  test: ProviderTest;
  onTest: () => void;
  /** Whoever the provider says has an email here gets in without an invitation; empty: nobody. */
  domain: string;
  onDomain: (domain: string) => void;
  /** Nothing to save, not before the provider was tried, or ready. */
  save: "none" | "untried" | "ready";
  onSave: () => void;
}) {
  return (
    <div className="space-y-7">
      <SettingsSection label="How your team signs in">
        <WayChoice way={way} onChange={onWay} />
      </SettingsSection>
      {way === "provider" && (
        <>
          <SettingsSection label="Provider">
            <div className="rounded-xl border border-casuro-dark/10 bg-background p-4">
              <div className="max-w-[440px]">
                <ProviderForm draft={draft} onChange={onDraft} returnAddress={returnAddress} secretSaved={secretSaved} test={test} onTest={onTest} />
              </div>
            </div>
          </SettingsSection>
          <SettingsSection label="Who gets in without an invitation">
            <SettingsCard>
              <SettingsRow title="Everyone with an email at">
                <Input value={domain} onChange={(e) => onDomain(e.target.value.trim().toLowerCase())} aria-label="Domain" placeholder="acme.com" spellCheck={false} className="h-8 w-56 rounded-lg bg-background text-[13px] shadow-none md:text-[13px]" />
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>
        </>
      )}
      {save !== "none" && (
        <div className="flex justify-end">
          <Button variant="casuroDark" onClick={onSave} disabled={save === "untried"} className="h-8 rounded-lg px-3.5 text-[13px]">
            Save
          </Button>
        </div>
      )}
    </div>
  );
}
