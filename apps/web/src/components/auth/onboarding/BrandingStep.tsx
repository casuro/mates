"use client";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { Id } from "../../../../convex/_generated/dataModel";
import { setCurrentOrgIdCookie } from "@/lib/org-cookie";
import { Check, Globe, Image } from "@phosphor-icons/react/ssr";
import { GO, Refused } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";

interface BrandingStepProps {
  orgName: string;
  website: string;
  onSubmit: (formData: FormData) => Promise<{ success: boolean; orgId: string } | void>;
}

type Phase = "creating" | "scraping" | "completed" | "failed";

const SCRAPE_TIMEOUT_MS = 30_000;

const steps = [
  { label: "Creating your organization", icon: Check, duration: 2000 },
  { label: "Reading your website", icon: Globe, duration: 4000 },
  { label: "Finding your logo", icon: Image, duration: 5000 },
];

export function BrandingStep({ orgName, website, onSubmit }: BrandingStepProps) {
  const [phase, setPhase] = useState<Phase>("creating");
  const [orgId, setOrgId] = useState<string | null>(null);
  const [activeStep, setActiveStep] = useState(0);
  const hasStarted = useRef(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const org = useQuery(
    api.core.organizations.main.getOrganizationById,
    orgId ? { id: orgId as Id<"organizations"> } : "skip"
  );

  useEffect(() => {
    if (hasStarted.current) return;
    hasStarted.current = true;

    async function createOrg() {
      const formData = new FormData();
      formData.set("name", orgName);
      formData.set("website", website);

      try {
        const result = await onSubmit(formData);
        if (result?.success && result.orgId) {
          setOrgId(result.orgId);
          setCurrentOrgIdCookie(result.orgId);
          setPhase("scraping");

          timeoutRef.current = setTimeout(() => {
            setPhase((current) => (current === "scraping" ? "completed" : current));
          }, SCRAPE_TIMEOUT_MS);
        } else {
          setPhase("failed");
        }
      } catch {
        setPhase("failed");
      }
    }

    createOrg();
    return () => { if (timeoutRef.current) clearTimeout(timeoutRef.current); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Progress through visual steps
  useEffect(() => {
    if (phase !== "creating" && phase !== "scraping") return;
    if (activeStep >= steps.length - 1) return;

    const timer = setTimeout(() => {
      setActiveStep((s) => Math.min(s + 1, steps.length - 1));
    }, steps[activeStep].duration);

    return () => clearTimeout(timer);
  }, [activeStep, phase]);

  useEffect(() => {
    if (!org) return;
    if (org.brandingStatus === "completed" || org.brandingStatus === "failed") {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      window.location.href = "/";
    }
  }, [org?.brandingStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (phase === "completed") {
      window.location.href = "/";
    }
  }, [phase]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
    >
      <AnimatePresence mode="wait">
        {(phase === "creating" || phase === "scraping") && (
          <motion.div
            key="loading"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.3 }}
          >
            <div className="space-y-3">
              {steps.map((step, i) => {
                const isDone = i < activeStep;
                const isActive = i === activeStep;
                const isPending = i > activeStep;
                const StepIcon = step.icon;

                return (
                  <motion.div
                    key={step.label}
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: i * 0.1, duration: 0.3 }}
                    className="flex items-center gap-3"
                  >
                    <div
                      className={`size-7 rounded-full flex items-center justify-center transition-colors duration-500 ${
                        isDone
                          ? "bg-casuro-green/10"
                          : isActive
                            ? "bg-casuro-dark/5"
                            : "bg-casuro-dark/5"
                      }`}
                    >
                      {isDone ? (
                        <Check className="size-3.5 text-casuro-green" />
                      ) : (
                        <StepIcon
                          className={`size-3.5 transition-colors duration-500 ${
                            isActive ? "text-casuro-dark" : "text-casuro-dark/30"
                          }`}
                        />
                      )}
                    </div>
                    <span
                      className={`text-sm transition-colors duration-500 ${
                        isDone
                          ? "text-casuro-green"
                          : isActive
                            ? "text-casuro-dark font-medium"
                            : "text-casuro-dark/30"
                      }`}
                    >
                      {step.label}
                      {isActive && (
                        <motion.span
                          animate={{ opacity: [1, 0.3, 1] }}
                          transition={{ duration: 1.5, repeat: Infinity }}
                          className="ml-0.5"
                        >
                          ...
                        </motion.span>
                      )}
                      {isDone && (
                        <span className="ml-0.5">
                          {isPending ? "" : ""}
                        </span>
                      )}
                    </span>
                  </motion.div>
                );
              })}
            </div>
          </motion.div>
        )}

        {phase === "failed" && (
          <motion.div
            key="error"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
            className="space-y-2"
          >
            <Refused>Something went wrong. Try again.</Refused>
            <Button type="button" variant="casuroDark" onClick={() => window.location.reload()} className={GO}>
              Try again
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
