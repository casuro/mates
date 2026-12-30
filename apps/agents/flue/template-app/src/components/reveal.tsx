"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

// Fades a block up into place the first time it scrolls into view. Wrap a
// section, a card or a heading; stagger a row by giving each one a larger
// `delay` (seconds).
//
// The block is in the page's HTML fully visible, so it shows without
// JavaScript, to a search engine and in a picture of the page. Only a block
// that is still below the screen once the page is running is hidden, and
// then shown as it arrives. People who ask their device for less motion
// never see it move.
export function Reveal({
  children,
  delay = 0,
  className,
}: Readonly<{ children: React.ReactNode; delay?: number; className?: string }>) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"shown" | "waiting" | "arriving">("shown");

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (node.getBoundingClientRect().top < window.innerHeight) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setState("arriving");
        observer.disconnect();
      },
      { rootMargin: "0px 0px -60px 0px" },
    );
    // Hidden only once something is watching for its arrival.
    observer.observe(node);
    setState("waiting");
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={cn(
        state === "waiting" && "translate-y-4 opacity-0",
        state === "arriving" && "translate-y-0 opacity-100 transition-[opacity,translate] duration-500 ease-out",
        className,
      )}
      style={state === "arriving" && delay > 0 ? { transitionDelay: `${delay}s` } : undefined}
    >
      {children}
    </div>
  );
}
