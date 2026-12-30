"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A text shown whole, scrolled inside a height the caller sets. It fades at
 * the foot while there is more below, so a cut between two lines is never
 * taken for the end.
 */
export function ScrollText({ id, text, className }: { id?: string; text: string; className: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [more, setMore] = useState(false);
  const measure = () => {
    const el = ref.current;
    if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 2);
  };
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [text]);
  return (
    <p
      ref={ref}
      id={id}
      // Scrolled with the keys too.
      tabIndex={0}
      onScroll={measure}
      className={cn(
        "my-scroll overscroll-contain break-words whitespace-pre-wrap text-casuro-dark",
        more && "[mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)]",
        className,
      )}
    >
      {text}
    </p>
  );
}
