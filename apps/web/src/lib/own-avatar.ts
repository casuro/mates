// A mate's own avatar: three stills of one character its owner had made
// (convex/mates/avatars), handed out beside the mate's `shape`. The shape
// stays, so a mate whose pictures cannot be shown is still its animal.
// Pure rules only; components/mates/own-face.tsx draws them.

export type OwnAvatar = {
  avatarId: string;
  /** Picture addresses; a state not made yet carries `standing`'s. */
  standing: string;
  laptop: string;
  phone: string;
};

export type AvatarState = "standing" | "laptop" | "phone";

const isAvatar = (value: unknown): value is OwnAvatar => {
  if (typeof value !== "object" || value === null) return false;
  const { standing, laptop, phone } = value as Partial<Record<AvatarState, unknown>>;
  return [standing, laptop, phone].every((url) => typeof url === "string") && standing !== "";
};

/**
 * The own avatar a query row carries, or null. Rows name it `avatar`; one
 * that flattens a mate into its own fields (a notification) names it
 * `mateAvatar`, as it does `mateShape`.
 */
export function avatarOf(row: object | null | undefined, field: "avatar" | "mateAvatar" = "avatar"): OwnAvatar | null {
  const value: unknown = row ? (row as Record<string, unknown>)[field] : null;
  return isAvatar(value) ? value : null;
}

/** An own avatar of which only one picture is at hand. */
export const avatarOfPicture = (picture: string | null): OwnAvatar | null => (picture ? { avatarId: "", standing: picture, laptop: picture, phone: picture } : null);

// The animals have more poses than an own avatar: each is the nearest of
// the three.
const NEAREST: Record<string, AvatarState> = {
  neutral: "standing",
  thinking: "standing",
  notes: "laptop",
  laptop: "laptop",
  phone: "phone",
};

/** Which still to be: the pose asked for, else at the laptop while working, else standing. */
export function avatarState({ portrait, working = false }: { portrait?: string; working?: boolean }): AvatarState {
  if (portrait) return NEAREST[portrait] ?? "standing";
  return working ? "laptop" : "standing";
}

/**
 * The picture to show: the state's, else standing's when that one could not
 * load, else null, and the mate is drawn as its animal.
 */
export function avatarPicture(avatar: OwnAvatar, state: AvatarState, failed: readonly string[]): string | null {
  return [avatar[state], avatar.standing].find((url) => url && !failed.includes(url)) ?? null;
}
