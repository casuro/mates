"use client";

import { ClipMascot, characterOf } from "@/components/mates/clip-mascot";
import { OwnFace } from "@/components/mates/own-face";
import { PROVIDER_LABELS, providerLogo, providerOf } from "@/components/panel/agent-visuals";
import type { OwnAvatar } from "@/lib/own-avatar";
import { cn } from "@/lib/utils";
import { animalFor } from "../../../convex/lib/agentLooks";

// The face of every agent the app shows: a mate, the builder and its
// helpers. It is one of the animals (components/mates/clip-mascot), or the
// mate's own avatar.

/** Whose agent it is, when it is no mate: the app builder's. */
export type MascotTeam = "builder";

type MateMascotProps = {
  /** The agent is at work, at its laptop. */
  working?: boolean;
  /** An animal's id; anything else is an animal picked by `label`. */
  shape?: string;
  /** A mate's own avatar; it goes before the animal. */
  avatar?: OwnAvatar | null;
  team?: MascotTeam;
  /** With a `team`, the colour the agent stands on, as hex, which tells two of the same animal apart. */
  ink?: string;
  /** A model id; its provider logo sits in the bottom-right corner. */
  model?: string | null;
  /** Rendered size in px. */
  size?: number;
  /** One still picture. Use it in lists: a live animal plays its clips. */
  frozen?: boolean;
  label?: string;
  className?: string;
};

/** An agent's or a mate's face. */
export function MateMascot({
  working = false,
  shape,
  avatar,
  team,
  ink,
  model = null,
  size = 32,
  frozen = false,
  label = "Agent",
  className,
}: MateMascotProps) {
  const provider = model ? providerOf(model) : null;
  const ground = team ? ink : undefined;
  const alone = !provider && !ground;
  const face = (
    <OwnFace
      avatar={avatar}
      size={size}
      working={working}
      label={label}
      className={alone ? className : undefined}
      fallback={
        <ClipMascot
          character={characterOf(shape) ?? animalFor(label)}
          wearer={label}
          size={size}
          live={!frozen}
          working={working}
          // The clip's white would darken on the colour if it were blended away.
          cutOut={Boolean(ground)}
          label={label}
          className={alone ? className : undefined}
        />
      }
    />
  );
  if (alone) return face;
  return (
    <span className={cn("relative inline-flex shrink-0", className)} style={{ width: size, height: size }}>
      {ground ? (
        <span
          className="flex overflow-hidden rounded-full"
          style={{ backgroundColor: `color-mix(in srgb, ${ground} 28%, transparent)` }}
        >
          {face}
        </span>
      ) : (
        face
      )}
      {provider && <ProviderChip provider={provider} size={size} />}
    </span>
  );
}

/** The logo of the provider an agent's model comes from, in the face's bottom-right corner. */
function ProviderChip({ provider, size }: { provider: string; size: number }) {
  const chip = Math.max(12, Math.round(size * 0.42));
  return (
    <span
      className="absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-full bg-casuro-muted ring-2 ring-background"
      style={{ width: chip, height: chip }}
      title={PROVIDER_LABELS[provider]}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={providerLogo(provider)}
        alt={PROVIDER_LABELS[provider]}
        style={{ width: chip * 0.62, height: chip * 0.62 }}
      />
    </span>
  );
}
