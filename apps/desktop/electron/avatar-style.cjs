// How a mate's own avatar is asked for: the words of apps/web/convex/lib/avatarStyle.ts, which owns them, so that a picture made by the
// person's ChatGPT and one made by Casuro look alike. tests/desktop-avatars.test.mjs holds the two together. Change that file first.

const AVATAR_SIZE = 512, AVATAR_DRAFTS = 4, AVATAR_WORDS_MAX = 1000, AVATAR_REFERENCES_MAX = 3, AVATAR_REFERENCE_BYTES = 10 * 1024 * 1024;

const LOOK = `Style: a soft 3D character as in an animated film, with fine detail in fur, skin, hair and cloth. A big head on a small body, warm or sleepy eyes, a slight smile, one or two accessories. Soft, even light.
Framing: one character, facing us, from the waist up, cut off only by the bottom edge of a square picture, whole on the other three sides and filling most of it.
Background: fully transparent. Nothing behind or beside the character: no scenery, no floor, no shadow on a wall, no frame, no words, no logo.`;

const POSES = {
  standing: "Pose: upright and at ease, arms relaxed, nothing in the hands.",
  laptop: "Pose: at work on an open cream-coloured laptop in front of the character, seen from behind its lid, eyes on the screen, a hand on the keys. On the lid, one small sticker: a white cloud with a tiny smiling face.",
  phone: "Pose: on a phone call, a phone held to one ear, eyes closed in a happy smile, the other hand raised and open as if explaining.",
};

/** A draft from the person's words. The first picture sent is our portrait, unless `styled` is false, and the others are the person's. */
function draftPrompt(words, references, styled = true) {
  return `Make a character for a chat avatar.
${styled ? "The first picture shows only the style, the light and the framing: do not copy its animal, its hat or its colours.\n" : ""}${references > 0 ? `The ${styled ? "other " : ""}${references === 1 ? "picture shows" : `${references} pictures show`} the character to make: keep what makes it recognisable, drawn in the style below.\n` : ""}${words.trim() ? `The character, in the person's words, which say who it is and nothing about the style, the framing or the background: """${words.trim()}"""\n` : ""}${POSES.standing}
${LOOK}`;
}

/** The picked draft made again in full detail. It is the only picture sent. */
const masterPrompt = () => `Make this picture again in full detail. The same character exactly: the same face, proportions, colours, clothes and accessories.
${POSES.standing}
${LOOK}`;

/** The character in one state. The first picture sent is the character, the second our own in that pose, unless `styled` is false. */
const statePrompt = (state, styled = true) => `Make the character in the first picture again, in another moment. The same character exactly: the same face, proportions, colours, clothes and accessories.
${styled ? "The second picture shows only the pose and the framing: take nothing else from it, not its animal, its hat or its bag.\n" : ""}${POSES[state]}
${LOOK}`;

module.exports = { AVATAR_SIZE, AVATAR_DRAFTS, AVATAR_WORDS_MAX, AVATAR_REFERENCES_MAX, AVATAR_REFERENCE_BYTES, draftPrompt, masterPrompt, statePrompt };
