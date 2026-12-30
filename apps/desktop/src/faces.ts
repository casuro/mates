import type { AvatarState, MateAvatar } from "./types";

// Every picture a mate can have. To use other pictures, put them in public/faces and change this table: square, cut out on a
// transparent background, the figure standing on the bottom edge, and about 62% of the square covered so all look one size.

export const CHARACTERS: Record<string, { label: string; file: string }> = {
  penguin: { label: "Penguin", file: "penguin.png" },
  koala: { label: "Koala", file: "koala.png" },
  elephant: { label: "Elephant", file: "elephant.png" },
  "red-panda": { label: "Red panda", file: "red-panda.png" },
};

/** The character of a mate's `face`. An older one may carry a colour too, as in "penguin:blue". */
export function readFace(face: string): string {
  const id = face.split(":")[0];
  return CHARACTERS[id] ? id : Object.keys(CHARACTERS)[0];
}

/** The character the fewest mates have. */
export function anyFace(taken: string[]): string {
  const used = taken.map(readFace), count = (c: string) => used.filter((u) => u === c).length;
  return Object.keys(CHARACTERS).sort((a, b) => count(a) - count(b))[0];
}

/** What a mate looks like: its character, and its own avatar if it has one. */
export type Look = { face: string; avatar?: MateAvatar | null };

/** The address of its picture. `bad`: those that could not be loaded. Its own avatar comes first, then that one standing, then its character. */
export function drawn({ face, avatar }: Look, at: AvatarState, bad: string[] = []): string {
  const id = readFace(face), own = avatar ? [avatar[at], avatar.standing] : [];
  return own.find((src) => src && !bad.includes(src)) ?? `./faces/${at === "standing" ? CHARACTERS[id].file : `${id}-${at}.webp`}`;
}
