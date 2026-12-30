// When the voice takes its turn. The speech model marks the end of a turn
// after half a second of silence, which is a breath, not an end: "how far
// away is... the location" came through as three turns and got three replies. So the end of a turn is decided here, from the words: what
// is said close together is one request, and a sentence left hanging is
// waited for longer.

/** After words that can stand on their own, and after ones that cannot. */
const DONE_MS = 800;
const HANGING_MS = 2_000;

/** Words a finished request rarely ends on. */
const OPEN_ENDED = new Set("a about an and are as at because but by can for from how if in into is like my of on or so than that's the then to uh um was were what's when where which who will with your".split(" "));

/** Whether there is a word in it at all: a cough or a click transcribes to nothing, or to punctuation. */
export const hasWords = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

/** How long to wait after these words before answering them. */
export function pauseAfter(text: string): number {
  const said = text.trim();
  if (/(\.\.\.|…|[,;:-])$/.test(said)) return HANGING_MS;
  // Whatever mark ends it: the transcriber closes a broken-off "can you tell
  // me what is" with a question mark of its own.
  const last = said.toLowerCase().match(/[\p{L}\p{N}']+(?=[^\p{L}\p{N}]*$)/u)?.[0] ?? "";
  return OPEN_ENDED.has(last) ? HANGING_MS : DONE_MS;
}

const GOODBYE =
  /\b(good ?bye|bye|good ?night|hang up|end the call|talk (to you )?(later|soon|tomorrow)|see you (later|soon|then|tomorrow|around)|(that's|that is|that'll be|that will be) (all|it|everything)|(i'm|i am|we're|we are) (done|good|all set)|nothing else|(have|got) to go|gotta go|thanks?( you)?( so much| very much| a lot)?[.!]*$)|^\W*(no|nope|see you)\b/i;

/** Whether these words end a call. "I'm going to see you", misheard, must not hang up on the owner. */
export const saysGoodbye = (text: string): boolean => GOODBYE.test(text.replace(/’/g, "'"));

/** Calls `reply` once for everything the caller says between two real pauses. */
export class CallerTurn {
  #heard: string | null = null;
  #speaking = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #over = false;

  constructor(private readonly reply: () => void) {}

  /** The caller started or stopped making a sound. */
  speaking(on: boolean): void {
    this.#speaking = on;
    this.#wait();
  }

  /** A stretch of the caller's speech, transcribed. */
  heard(text: string): void {
    if (!hasWords(text)) return;
    this.#heard = text;
    this.#wait();
  }

  /** The call is ending: nothing more is answered. */
  end(): void {
    this.#over = true;
    clearTimeout(this.#timer);
  }

  #wait(): void {
    clearTimeout(this.#timer);
    if (this.#over || this.#speaking || this.#heard === null) return;
    this.#timer = setTimeout(() => {
      this.#heard = null;
      this.reply();
    }, pauseAfter(this.#heard));
  }
}
