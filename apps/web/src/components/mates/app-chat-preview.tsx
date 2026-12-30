"use client";

import { motion, useReducedMotion } from "motion/react";
import DotField from "@/components/kokonutui/dot-field";
import { cn } from "@/lib/utils";

// The window at the top of an app's card in a mate's chat (app-chat-card.tsx).
// It always shows the app: its picture once there is one, and until then a
// page being laid out on Kokonut's dot field, which moves only while work is
// under way.

type PreviewState = "making" | "stopped" | "still";

/** The pieces of a page, in the order they land, as percentages of the window. Solid, so no dots show through. */
const PIECES: { id: string; x: number; y: number; w: number; h: number; ink: string }[] = [
  { id: "logo", x: 8, y: 9, w: 9, h: 5, ink: "bg-[color-mix(in_srgb,var(--color-casuro-dark)_35%,var(--color-background))]" },
  { id: "link-1", x: 70, y: 9.75, w: 9, h: 3.5, ink: "bg-[color-mix(in_srgb,var(--color-casuro-dark)_12%,var(--color-background))]" },
  { id: "link-2", x: 83, y: 9.75, w: 9, h: 3.5, ink: "bg-[color-mix(in_srgb,var(--color-casuro-dark)_12%,var(--color-background))]" },
  { id: "title", x: 8, y: 26, w: 50, h: 9, ink: "bg-[color-mix(in_srgb,var(--color-casuro-dark)_35%,var(--color-background))]" },
  { id: "line", x: 8, y: 40, w: 36, h: 4, ink: "bg-[color-mix(in_srgb,var(--color-casuro-dark)_15%,var(--color-background))]" },
  { id: "button", x: 8, y: 50, w: 17, h: 9.5, ink: "bg-casuro-blue" },
  { id: "card-1", x: 8, y: 68, w: 26.5, h: 32, ink: "bg-casuro-muted-strong" },
  { id: "card-2", x: 36.75, y: 68, w: 26.5, h: 32, ink: "bg-casuro-muted-strong" },
  { id: "card-3", x: 65.5, y: 68, w: 26.5, h: 32, ink: "bg-casuro-muted-strong" },
];

const LOOP_SECONDS = 7;

/** A page laid out piece by piece, over and over while it is being made. */
function PageDrawing({ moving }: { moving: boolean }) {
  return (
    <div className="absolute inset-0">
      {PIECES.map(({ id, x, y, w, h, ink }, i) => {
        const lands = 0.05 + i * 0.055;
        return (
          <motion.span
            key={id}
            className={cn("absolute origin-left", ink, id.startsWith("card") ? "rounded-t-md" : "rounded-full")}
            style={{ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` }}
            initial={false}
            animate={moving ? { opacity: [0, 0, 1, 1, 0], scaleX: [0.3, 0.3, 1, 1, 1] } : { opacity: 1, scaleX: 1 }}
            transition={moving ? { duration: LOOP_SECONDS, times: [0, lands, lands + 0.06, 0.92, 1], ease: "easeOut", repeat: Infinity } : { duration: 0.3 }}
          />
        );
      })}
    </div>
  );
}

export function AppChatPreview({
  name,
  address,
  coverUrl,
  state,
}: {
  name: string;
  /** Where the app is published, or null. */
  address: string | null;
  coverUrl: string | null;
  state: PreviewState;
}) {
  const still = useReducedMotion();
  return (
    <div className="overflow-hidden rounded-xl border-[0.5px] border-casuro-dark/20 bg-background">
      <div aria-hidden className="grid h-7 grid-cols-[1fr_auto_1fr] items-center gap-3 border-b-[0.5px] border-casuro-dark/15 px-3">
        <span className="flex gap-1">
          {[0, 1, 2].map((i) => (
            <span key={i} className="size-1.5 rounded-full bg-casuro-dark/20" />
          ))}
        </span>
        <span className="max-w-[240px] truncate text-[11px] leading-4 text-casuro-dark/50">{address?.replace(/^https?:\/\//, "") ?? name}</span>
      </div>
      <div className="relative isolate aspect-[1200/630] overflow-hidden">
        {coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a picture from file storage, at an address that changes with every version
          <img
            src={coverUrl}
            alt=""
            decoding="async"
            className="size-full object-cover object-top transition-transform duration-500 ease-out motion-safe:group-hover:scale-[1.015]"
          />
        ) : (
          <>
            {state === "making" ? <DotField aria-hidden interactive={false} spacing={12} className="absolute inset-0 -z-10 opacity-40" /> : null}
            <div className={cn("absolute inset-0", state === "making" ? "" : "opacity-40 grayscale")}>
              <PageDrawing moving={state === "making" && !still} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
