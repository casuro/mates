"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { cn } from "@/lib/utils";

// A box whose height follows its content smoothly: a dialog that swaps one
// tab or step for a taller or shorter one grows and shrinks instead of
// jumping. The content is measured as it resizes, and the first height is
// set without animating.

export function AutoHeight({ children, className }: { children: React.ReactNode; className?: string }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | "auto">("auto");
  const [ready, setReady] = useState(false);

  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    const frame = requestAnimationFrame(() => setReady(true));
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return (
    <motion.div
      initial={false}
      animate={{ height }}
      transition={ready ? { type: "spring", stiffness: 420, damping: 40, mass: 0.8 } : { duration: 0 }}
      // A little room on every side, so focus rings at the edge are not clipped.
      className="-m-1 overflow-hidden"
    >
      <div ref={inner} className={cn("p-1", className)}>
        {children}
      </div>
    </motion.div>
  );
}
