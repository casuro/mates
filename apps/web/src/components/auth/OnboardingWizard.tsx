"use client";

import { useState } from "react";
import { AnimatePresence } from "motion/react";
import { AuthFrame } from "@/components/auth/auth-frame";
import { SignOutLink } from "@/components/auth/sign-out-link";
import { OrgNameStep } from "./onboarding/OrgNameStep";
import { WebsiteStep } from "./onboarding/WebsiteStep";
import { BrandingStep } from "./onboarding/BrandingStep";

interface OnboardingWizardProps {
  domain: string;
  onSubmit: (formData: FormData) => Promise<{ success: boolean; orgId: string } | void>;
}

export function OnboardingWizard({ domain, onSubmit }: OnboardingWizardProps) {
  const [step, setStep] = useState(1);
  const [orgName, setOrgName] = useState("");
  const [website, setWebsite] = useState(`https://${domain}`);

  return (
    <AuthFrame title={step === 1 ? "Name your organization" : step === 2 ? "Your website" : `Setting up ${orgName}`}>
      <div className="w-full">
        <AnimatePresence mode="wait" initial={false}>
          {step === 1 && (
            <OrgNameStep
              key="org-name"
              value={orgName}
              onChange={setOrgName}
              onNext={() => setStep(2)}
            />
          )}

          {step === 2 && (
            <WebsiteStep
              key="website"
              value={website}
              onChange={setWebsite}
              onNext={() => setStep(3)}
              onBack={() => setStep(1)}
            />
          )}

          {step === 3 && (
            <BrandingStep
              key="branding"
              orgName={orgName}
              website={website}
              onSubmit={onSubmit}
            />
          )}
        </AnimatePresence>
        {step < 3 && <div className={step === 1 ? "mt-1" : undefined}><SignOutLink /></div>}
      </div>
    </AuthFrame>
  );
}
