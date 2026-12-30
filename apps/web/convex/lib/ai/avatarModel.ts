// The one place the avatar model is named, and what a call to it may cost.

export const AVATAR_MODEL = "openai/gpt-image-2.6-sunburst";

/** The two qualities we ask for: a draft to choose from, and a picture that is kept. */
export type AvatarQuality = "medium" | "high";

/**
 * USD held before a picture is made: its output at $30 per million image
 * tokens and each picture sent along at $8, both rounded up. What is
 * charged is the cost OpenRouter states in the answer.
 */
export const avatarHoldUsd = (quality: AvatarQuality, pictures: number) => (quality === "high" ? 0.2 : 0.06) + 0.02 * pictures;

/** The most one call is held at. */
export const AVATAR_MAX_HOLD_USD = avatarHoldUsd("high", 2);
