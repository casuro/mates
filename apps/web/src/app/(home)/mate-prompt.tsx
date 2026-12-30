"use client";

import { Fire } from "@phosphor-icons/react/ssr";
import AIComposer, { type ComposerTarget } from "@/components/kokonutui/ai-composer";
import { MateAvatar, mateInk } from "@/components/mates/mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import type { Doc } from "../../../convex/_generated/dataModel";

// The Mates quick-create box, the same move as Assessments: say what you
// want done, and it lands in a conversation. With a mate picked on the
// box, it lands in that mate's; with none, in an existing mate's if one
// already does this, or a new one's if not (convex/mates/quickStart.ts
// decides). The box is the one message box (Kokonut UI's AI Composer), centred on the page;
// the band above it says which of the two will happen, and a picked mate
// tints the box its own colour.

const ANY_MATE = {
  label: "Choose a mate",
  icon: <Fire className="size-4" />,
  hint: "No mate picked: this goes to the one that fits, or a new one",
  invite: "to choose a mate",
};

/** What a mate is for, in the few words the band above the box has room for. */
function purpose(instructions: string) {
  const text = instructions.replace(/\s+/g, " ").trim();
  return text.length > 110 ? `${text.slice(0, 110).trimEnd()}…` : text;
}

export function MatePrompt({
  mates,
  onSubmit,
  disabled,
}: {
  /** The mates an ask can be sent straight to. */
  mates: Doc<"mates">[];
  /**
   * `mateId` is the mate picked on the box, or null to let Casuro choose;
   * `images` are what the "+" attached.
   */
  onSubmit: (prompt: string, mateId: Doc<"mates">["_id"] | null, images: File[]) => Promise<void>;
  disabled?: boolean;
}) {
  const targets: ComposerTarget[] = mates.map((mate) => ({
    id: mate._id,
    label: mate.name,
    placeholder: `Ask ${mate.name} ...`,
    hint: purpose(mate.instructions) || undefined,
    color: mateInk(mate.color),
    icon: <MateAvatar name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} size={16} />,
  }));
  return (
    <AIComposer
      tall
      id="tour-mates-prompt"
      placeholder="I'd like a mate that ..."
      targets={targets}
      anyTarget={ANY_MATE}
      targetsLabel="Mates"
      activity="Finding the mate"
      // Images only: they are what a mate's chat takes.
      accept="image/*"
      onSubmit={({ text, target, files }) =>
        onSubmit(text.trim(), (target?.id as Doc<"mates">["_id"] | undefined) ?? null, files)
      }
      disabled={disabled}
      className="mx-auto mb-10 max-w-2xl"
    />
  );
}
