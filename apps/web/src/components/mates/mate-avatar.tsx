"use client";

import { COLOR_CHOICES } from "@/components/panel/agent-visuals";
import type { OwnAvatar } from "@/lib/own-avatar";
import { animalFor } from "../../../convex/lib/agentLooks";
import { ClipMascot, characterOf, type Portrait } from "./clip-mascot";
import { OwnFace } from "./own-face";

// A mate's face: its own avatar when it has one (./own-face), or the animal
// it is (./clip-mascot), which the server says (convex/lib/agentLooks
// shapeOf).

export const DEFAULT_MATE_COLOR = "emerald";

/** The colour a mate's name is written in where someone mentions it. */
export function mateInk(color?: string | null): string {
  return (COLOR_CHOICES[color ?? ""] ?? COLOR_CHOICES[DEFAULT_MATE_COLOR]).ink;
}

type MateAvatarProps = {
  name: string;
  /** What the picture is called to a screen reader; the name unless given. */
  label?: string;
  /** The mate's own avatar (lib/own-avatar avatarOf); it goes before the animal. */
  avatar?: OwnAvatar | null;
  /** An animal's id; anything else is an animal picked by the name. */
  shape?: string | null;
  size?: number;
  /** One still picture (lists); a live animal plays its clips. */
  frozen?: boolean;
  /** The mate is at work, at its laptop. */
  working?: boolean;
  /** Which still picture to show when frozen. */
  portrait?: Portrait;
  /**
   * A live animal has its white cut out rather than blended away
   * (./clip-mascot): for a face on a surface whose colour changes, where
   * the blend flashes as the colour moves.
   */
  cutOut?: boolean;
  className?: string;
};

export function MateAvatar({
  name,
  label = name,
  avatar,
  shape,
  size = 28,
  frozen = true,
  working = false,
  portrait,
  cutOut,
  className,
}: MateAvatarProps) {
  return (
    <OwnFace
      avatar={avatar}
      size={size}
      working={working}
      portrait={portrait}
      label={label}
      className={className}
      fallback={
        <ClipMascot
          character={characterOf(shape) ?? animalFor(name)}
          wearer={name}
          size={size}
          live={!frozen}
          working={working}
          portrait={portrait}
          cutOut={cutOut}
          label={label}
          className={className}
        />
      }
    />
  );
}
