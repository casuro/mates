// The voices a mate can have on a live call: the call's own, read by the pages that offer them and by the server.

export interface CallVoice { id: string; name: string; accent: string }

const LIST: Record<string, string> = {
  American: "marin gleam meridian", "Southern US": "delta cinder", British: "halo vesper", Irish: "willow stone", Australian: "pearl quartz ripple", Indian: "aabha", Filipino: "beacon",
  Arabic: "yomna nader", French: "brise sillage", German: "nuri juni flitz", Hindi: "nira", Japanese: "harema shida", Korean: "noeul sandeul", Mandarin: "bailin tanyang",
  Portuguese: "bossa tempo", Spanish: "senda lino", "Argentine Spanish": "calandria compas hornero", "Mexican Spanish": "luciernaga destello", Turkish: "yaz orkun",
};
/** The one of a mate that has picked none. */
export const DEFAULT_VOICE = "marin";
/** The default first, then those that speak English, then the rest by language. */
export const VOICES: CallVoice[] = Object.entries(LIST).flatMap(([accent, ids]) => ids.split(" ").map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1), accent })));
/** One that is not known, or none, is the default. */
export const voiceOf = (id: unknown): string => (VOICES.some((v) => v.id === id) ? (id as string) : DEFAULT_VOICE);
