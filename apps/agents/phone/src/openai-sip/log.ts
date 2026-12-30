// One line of the server's log. Phone numbers are masked here, in one place,
// because an error's text can hold one: OpenAI and the carriers quote the
// address they could not reach.

/** Ten digits or more, however they are spaced, on their own or after an escaped plus; not digits inside an id. */
const PHONE_NUMBER = /(?:(?<=%2B)|(?<![A-Za-z0-9_]))\+?\d(?:[\s().-]{0,2}\d){9,14}(?![A-Za-z0-9_])/gi;

/** Every phone number in a text, down to its last four digits. */
export const maskNumbers = (text: string): string => text.replace(PHONE_NUMBER, (number) => `...${number.replace(/\D/g, "").slice(-4)}`);

export const logLine = (message: string, fields: Record<string, unknown> = {}): string =>
  JSON.stringify({ at: new Date().toISOString(), message, ...fields }, (_key, value: unknown) => (typeof value === "string" ? maskNumbers(value) : value));
