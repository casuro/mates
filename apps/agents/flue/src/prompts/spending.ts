// What the prompts say of spending. Nothing is charged here; an edition that
// charges has words of its own in this file (EDITIONS.md).

/** Of an app that was refused rather than broken. */
export const APP_REFUSED = "A refusal is not worth a second try.";

/** What stops the web agent, besides an error of its own. */
export const WEB_REFUSAL = "a refusal";

/** How many pictures, and what to do when one is refused. */
export const picturesLine = (perTurn: number, owner: string): string =>
  `At most ${perTurn} pictures a turn: make one, show it, and make variations when ${owner} asks. If it is refused, say so.`;

/** What mentioning a mate in a channel costs. */
export const mentionCost = (_owner: string): string => "every mention wakes someone.";
