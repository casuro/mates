"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useUser } from "@clerk/nextjs";
import { useAction } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { fallbackGreeting, greetingSlot } from "../../../convex/lib/homeGreeting";
import { cn } from "@/lib/utils";
import { PAGE_TITLE } from "@/components/brand/page-type";

// The line above the Home prompt. It opens on a plain greeting made here
// from the person's name and their own clock, then swaps to the one a small
// model wrote for this part of their day (convex/mates/greeting.ts), if and
// when that arrives. A failure leaves the plain one standing.

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/** The person's own date, weekday and hour, which the server cannot know. */
function localNow() {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    weekday: now.toLocaleDateString("en-US", { weekday: "long" }),
    hour: now.getHours(),
  };
}

export function HomeGreeting({ organizationId }: { organizationId: Id<"organizations"> | null }) {
  const { user } = useUser();
  const greet = useAction(api.mates.greeting.forHome);
  const [local, setLocal] = useState(localNow);
  const slot = greetingSlot(local.date, local.hour);
  // What was written, and for which part of which day: a page left open
  // overnight does not go on saying yesterday evening's.
  const [written, setWritten] = useState<{ slot: string; text: string } | null>(null);

  useEffect(() => {
    const look = () => {
      const now = localNow();
      setLocal((was) => (greetingSlot(was.date, was.hour) === greetingSlot(now.date, now.hour) ? was : now));
    };
    const timer = setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);

  useEffect(() => {
    if (!organizationId) return;
    let live = true;
    greet({ organizationId, ...local })
      .then((greeting) => {
        if (live && greeting) setWritten({ slot, text: greeting.text });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [greet, organizationId, local, slot]);

  const text = written?.slot === slot ? written.text : fallbackGreeting(user?.firstName ?? undefined, local.hour);

  return (
    <h1 className={cn("relative mb-6", PAGE_TITLE)}>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          animate={{ opacity: 1, filter: "blur(0px)", y: 0 }}
          className="block"
          exit={{ opacity: 0, filter: "blur(3px)", y: -6 }}
          initial={{ opacity: 0, filter: "blur(3px)", y: 6 }}
          key={text}
          transition={{ duration: 0.3, ease: EASE_OUT }}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </h1>
  );
}
