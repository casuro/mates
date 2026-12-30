"use client";

import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { OwnAvatar } from "@/lib/own-avatar";
import { characterOf, useClipLaptopOut } from "./clip-mascot";
import { MateAvatar } from "./mate-avatar";

/**
 * A mate at work where only answers are shown: its face alone, in the place
 * its reply will take. It grows in, works at its laptop, and shrinks away
 * when the turn ends. Rendered under AnimatePresence, which keeps it mounted
 * through that exit.
 */
export function MateWorking({
  name,
  shape,
  avatar,
  size = 28,
  settled = false,
}: {
  name: string;
  shape?: string | null;
  avatar?: OwnAvatar | null;
  size?: number;
  /**
   * Already there rather than growing in: for a face that takes over from
   * one already on screen (a channel reply's avatar slot), so all that plays
   * is its exit.
   */
  settled?: boolean;
}) {
  const still = useReducedMotion();
  const away = { opacity: 0, scale: still ? 1 : 0.4 };
  return (
    <motion.div
      className="mt-2 flex w-fit"
      initial={settled ? false : away}
      animate={{ opacity: 1, scale: 1 }}
      exit={away}
      transition={{ duration: still ? 0 : 0.2 }}
    >
      <MateAvatar name={name} shape={shape} avatar={avatar} size={size} frozen={false} working />
    </motion.div>
  );
}

/** How tall the clip mascot stands on the status line. */
const CLIP_STATUS_SIZE = 72;

/**
 * The status line above a chat's composer: the mate stands on the line, at its
 * left, and the line's words
 * (`children`: what it is doing, for how long, Stop) run beside it. It is
 * taller than the line, so it rises over the foot of the conversation, cut
 * out and above it, and what is said scrolls behind it. The words go when
 * the turn ends; the mascot stays until its laptop is put away. An own
 * avatar, or a character without clips, stands there as its still at the
 * laptop, and goes with the words.
 */
export function ClipMateStatus({
  name,
  shape,
  avatar,
  busy,
  children,
}: {
  name: string;
  shape?: string | null;
  avatar?: OwnAvatar | null;
  busy: boolean;
  children: ReactNode;
}) {
  const laptopOut = useClipLaptopOut(characterOf(shape), name);
  return (
    <AnimatePresence initial={false}>
      {(busy || laptopOut) && (
        <motion.div
          key="status"
          className="relative flex min-h-6 items-center gap-2 pr-1 text-xs text-muted-foreground"
          style={{ paddingLeft: CLIP_STATUS_SIZE + 8 }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25 }}
        >
          <div className="pointer-events-none absolute bottom-0 left-1 z-30">
            <MateAvatar
              name={name}
              shape={shape}
              avatar={avatar}
              size={CLIP_STATUS_SIZE}
              frozen={false}
              working={busy}
              cutOut
              label={`${name} at work`}
              className="block"
            />
          </div>
          {busy && children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
