"use client";

import { useMemo, useState, type ReactNode } from "react";
import type { Portrait } from "./clip-mascot";
import { avatarOf, avatarPicture, avatarState, type OwnAvatar } from "@/lib/own-avatar";
import { cn } from "@/lib/utils";

/**
 * A mate's own avatar, in the state that fits. The one place that decides
 * between it and the mate's animal: MateAvatar and MateMascot, which draw
 * every mate, hand it what they would otherwise draw as `fallback`, and
 * that is not mounted (so no clips are fetched) unless there is no avatar
 * or its pictures cannot load. The stills are transparent, so unlike the
 * animals they need no white taken out, on a light page or a dark one.
 */
export function OwnFace({
  avatar,
  size,
  working,
  portrait,
  label,
  className,
  fallback,
}: {
  avatar: OwnAvatar | null | undefined;
  size: number;
  working?: boolean;
  portrait?: Portrait;
  label: string;
  className?: string;
  fallback: ReactNode;
}) {
  // By address, so a picture made again is tried afresh.
  const [failed, setFailed] = useState<string[]>([]);
  const src = avatar ? avatarPicture(avatar, avatarState({ portrait, working }), failed) : null;
  if (!src) return fallback;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a stored file at its own address, already small
    <img
      src={src}
      alt={label}
      width={size}
      height={size}
      draggable={false}
      onError={() => setFailed((urls) => (urls.includes(src) ? urls : [...urls, src]))}
      // Transparent text: a picture that fails does not flash its name first.
      className={cn("inline-block max-w-none shrink-0 object-contain object-bottom text-transparent", className)}
      style={{ width: size, height: size }}
    />
  );
}

/**
 * A row's own avatar, the same object until a picture in it changes: a
 * mate's row is handed out anew whenever anything on it does, and a face
 * remounted each time would blink.
 */
export function useOwnAvatar(row: object | null | undefined): OwnAvatar | null {
  const { avatarId, standing, laptop, phone } = avatarOf(row) ?? {};
  return useMemo(
    () =>
      standing !== undefined && laptop !== undefined && phone !== undefined
        ? { avatarId: avatarId ?? "", standing, laptop, phone }
        : null,
    [avatarId, standing, laptop, phone],
  );
}
