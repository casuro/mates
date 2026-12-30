// What the Generate window (./avatar-maker) decides without drawing: which
// pictures may go along, which draft is picked, what a refusal says, and
// which avatars made in a window nobody keeps. The server is
// convex/mates/avatars.ts.

import type { OwnAvatar } from "@/lib/own-avatar";
import { AVATAR_REFERENCES_MAX, AVATAR_REFERENCE_BYTES } from "../../../convex/lib/avatarStyle";

export const AVATAR_STATES = ["standing", "laptop", "phone"] as const;
export type AvatarState = (typeof AVATAR_STATES)[number];

export const REFERENCE_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** An avatar being made, as the server's `get` hands it out. */
export type MadeAvatar = {
  avatarId: string;
  status: "drafting" | "drafted" | "making" | "ready" | "failed";
  error?: string | null;
  drafts: (string | null)[];
  states: Record<AvatarState, { status?: "making" | "ready" | "failed"; url?: string | null; error?: string | null } | null | undefined>;
};

type Picked = { name: string; type: string; size: number };

/** The pictures that go along once `picked` are added, and why any of them did not. */
export function addReferences<F extends Picked>(now: readonly F[], picked: readonly F[]): { files: F[]; refused: string | null } {
  const files = [...now];
  let refused: string | null = null;
  for (const file of picked) {
    if (!REFERENCE_TYPES.includes(file.type)) refused ??= `${file.name} is not a PNG, JPEG or WebP picture`;
    else if (file.size > AVATAR_REFERENCE_BYTES) refused ??= `${file.name} is larger than ${AVATAR_REFERENCE_BYTES / 1024 / 1024} MB`;
    else if (files.length >= AVATAR_REFERENCES_MAX) refused ??= `${AVATAR_REFERENCES_MAX} pictures at most`;
    else files.push(file);
  }
  return { files, refused };
}

/** The draft that is chosen: the one picked while it is there, else the first that was drawn. */
export function pickedDraft(drafts: readonly (string | null)[], pick: number | null): number | null {
  if (pick !== null && drafts[pick]) return pick;
  const first = drafts.findIndex(Boolean);
  return first === -1 ? null : first;
}

/** The avatar as a mate wears it; null until it stands. A state not made yet, or failed, is the standing one. */
export function wearable(made: MadeAvatar | null | undefined): OwnAvatar | null {
  const standing = made?.states.standing?.url;
  if (!made || !standing) return null;
  return {
    avatarId: made.avatarId,
    standing,
    laptop: made.states.laptop?.url ?? standing,
    phone: made.states.phone?.url ?? standing,
  };
}

export type Refusal = { text: string; billing: boolean };

/** A reason as the window says it. One about credits ends in the way to Billing, which is drawn as a link instead. */
export function refusalFrom(reason: string): Refusal {
  const text = reason.replace(/\s*Credits are managed under Settings > Billing\.?\s*$/, "").replace(/\.$/, "");
  return { text, billing: text !== reason.replace(/\.$/, "") || /out of credits/i.test(reason) };
}

/** What a failed call says: the server's own sentence when it gave one. */
export function refusalOf(error: unknown, fallback: string): Refusal {
  const data = error && typeof error === "object" && "data" in error ? error.data : null;
  return refusalFrom(typeof data === "string" && data ? data : fallback);
}

/** The avatars made in a window that nothing keeps. */
export function unkept<Id extends string>(made: Iterable<Id>, kept: Id | null): Id[] {
  return [...made].filter((id) => id !== kept);
}
