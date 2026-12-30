// Spoken digits in the caller's words: a PIN (four) or a verification code
// (six) must not land in a transcript anyone reads later. A run of four to
// six digits, as numerals or number words, becomes dots; a longer run, a
// phone number someone wants called back on, is kept.
const DIGIT_WORD = "(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|\\d)";
const SEP = "[\\s,.-]*";
const DIGIT_RUN = new RegExp(`(?<!${DIGIT_WORD}${SEP})\\b${DIGIT_WORD}(?:${SEP}${DIGIT_WORD}){3,5}\\b(?!${SEP}${DIGIT_WORD})`, "gi");
export const redactDigits = (text: string): string => text.replace(DIGIT_RUN, "••••");
