"use client";

import { useState } from "react";
import { motion } from "motion/react";
import { AuthInput, GO, Refused } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";

interface OrgNameStepProps {
  value: string;
  onChange: (name: string) => void;
  onNext: () => void;
}

export function OrgNameStep({ value, onChange, onNext }: OrgNameStepProps) {
  const [touched, setTouched] = useState(false);
  const isValid = value.trim().length >= 2;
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
          id="org-name"
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setTouched(true)}
          aria-label="Organization name"
          aria-invalid={showError}
          placeholder="Acme"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && isValid) onNext();
          }}
        />
        <Refused>{showError && "Use at least 2 characters."}</Refused>
        <Button type="button" variant="casuroDark" onClick={onNext} disabled={!isValid} className={GO}>
          Continue
        </Button>
      </div>
    </motion.div>
  );
}
