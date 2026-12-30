"use client";

import { useState } from "react";
import { motion } from "motion/react";
import { AuthInput, GO, QUIET, Refused } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";

interface WebsiteStepProps {
  value: string;
  onChange: (url: string) => void;
  onNext: () => void;
  onBack: () => void;
}

function isValidUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function WebsiteStep({ value, onChange, onNext, onBack }: WebsiteStepProps) {
  const [touched, setTouched] = useState(false);
  const isValid = isValidUrl(value);
  const showError = touched && !isValid;

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className="space-y-2">
        <AuthInput
          id="org-website"
          type="url"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setTouched(true)}
          aria-label="Website"
          aria-invalid={showError}
          placeholder="https://example.com"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && isValid) onNext();
          }}
        />
        <Refused>{showError && "Start the address with https://"}</Refused>
        <Button type="button" variant="casuroDark" onClick={onNext} disabled={!isValid} className={GO}>
          Continue
        </Button>
      </div>
      <button type="button" onClick={onBack} className={`${QUIET} mt-1`}>
        Back
      </button>
    </motion.div>
  );
}
