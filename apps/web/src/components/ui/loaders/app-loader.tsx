"use client";

import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { EditionMark } from "@/components/edition-mark";

/** The shortest the loader shows, so a fast start does not flash it. */
const MIN_SHOWN_MS = 700;
/** How long it takes to fade away once the app is ready. */
const EXIT_MS = 320;
const EASE_OUT = [0.23, 1, 0.32, 1] as const;

interface AppLoaderProps {
  /** When true, the loader fades away. It breathes until then. */
  ready?: boolean;
  /** Called once it has faded away. */
  onComplete?: () => void;
}

/**
 * What the app shows while it signs in: its mark in a small circle,
 * breathing, which fades away to the page once it is ready.
 */
export function AppLoader({ ready = false, onComplete }: AppLoaderProps) {
  const still = useReducedMotion();
  const [minShown, setMinShown] = useState(false);
  const leaving = ready && minShown;

  useEffect(() => {
    const t = setTimeout(() => setMinShown(true), MIN_SHOWN_MS);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => onComplete?.(), EXIT_MS);
    return () => clearTimeout(t);
  }, [leaving, onComplete]);

  return (
    <motion.div
      role="status"
      aria-label="Loading"
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-background"
      initial={false}
      animate={{ opacity: leaving ? 0 : 1 }}
      transition={{ duration: EXIT_MS / 1000, ease: EASE_OUT }}
      style={{ pointerEvents: leaving ? "none" : "auto" }}
    >
      <motion.div
        className="flex size-14 items-center justify-center rounded-full bg-casuro-muted"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={
          leaving
            ? { opacity: 0, scale: 0.92 }
            : still
              ? { opacity: 1, scale: 1 }
              : { opacity: 1, scale: [1, 1.07, 1] }
        }
        transition={
          leaving || still
            ? { duration: EXIT_MS / 1000, ease: EASE_OUT }
            : {
                opacity: { duration: 0.3 },
                scale: { duration: 1.8, ease: "easeInOut", repeat: Infinity },
              }
        }
      >
        <EditionMark className="size-7" />
      </motion.div>
    </motion.div>
  );
}
