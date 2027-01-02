"use client";

import { useEffect, useRef, useState } from "react";

/** Fades what is cut off at the bottom, over the ground it stands on. */
export const FADE = "pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t to-transparent";

/** Whether something that scrolls goes on below what is seen of it. `content` is what it holds: looked at again when that changes. */
export function useGoesOn<T extends HTMLElement>(content: unknown) {
  const ref = useRef<T>(null);
  const [goesOn, setGoesOn] = useState(false);
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const look = () => setGoesOn(box.scrollHeight - box.scrollTop - box.clientHeight > 8);
    const sizes = new ResizeObserver(look); // looks once at the start too
    for (const part of [box, ...box.children]) sizes.observe(part);
    box.addEventListener("scroll", look, { passive: true });
    return () => {
      sizes.disconnect();
      box.removeEventListener("scroll", look);
    };
  }, [content]);
  return { ref, goesOn };
}
