// One live call. How a call goes is the web app's own (apps/web/src/lib/mate-chat/voice-call.ts); this gives it whom it is
// with, a mate or an app's builder (who.ts). What needs doing is the person's message in that chat, wherever the work runs.
import { voiceCall, type Voice, type VoiceAgent, type VoiceWire } from "../../../web/src/lib/mate-chat/voice-call";
import type { Api, Item } from "../types";

const STARTS = 8_000; // ms a message may be there before anything is seen of its turn
const TELLS = 3_000; // ms a question is told for, when the work goes on beside it: longer than voice-call.ts takes to say it
const BEFORE = 3_000; // characters of the chat the voice is told

/** The end of the chat as text, so that the voice knows what "it" is. */
function digest(items: readonly Item[], name: string) {
  const all = items.filter((i) => (i.kind === "user" || i.kind === "mate") && !i.event && i.text.trim()).slice(-30).map((i) => `${i.kind === "user" ? "The person" : name}: ${i.text.trim()}`).join("\n\n");
  return all.length > BEFORE ? `…${all.slice(-BEFORE)}` : all;
}

/** As it is now. */
type Now = {
  name: string; instructions: string; voice?: string;
  busy: boolean; step: string;
  /** What it wants of the person, as it is told aloud. `goesOn`: it works on meanwhile. */
  need?: { id: string; words: string; goesOn?: boolean };
  /** Why it cannot work, when its chat may not say so. */
  failure?: string;
  /** Why Casuro would refuse a call. */
  blocked?: string | null;
};
export type OnCall = {
  id: string;
  chat: () => Promise<Item[]>;
  /** Reads its state, and then follows it. */
  follow: (changed: () => void) => { read: Promise<unknown>; off: () => void };
  /** null: it is not there any more, which `gone` says. */
  now: () => Now | null; gone: string;
  open: VoiceAgent["open"]; send: VoiceAgent["send"]; stop: VoiceAgent["stop"];
};

/** `ended`: `why` in words for the person, "" when they ended it. Fails when the chat cannot be read. */
export async function startCall({ who, api, wire, started, lines, ended }: { who: OnCall; api: Pick<Api, "onItem" | "onCleared">; wire: VoiceWire; started: () => void; lines: (lines: Voice["lines"]) => void; ended: (why: string) => void }) {
  let items: Item[] = [], early: Item[] | null = [];
  const put = (list: Item[], item: Item) => [...list.filter((x) => x.id !== item.id), item].sort((a, b) => a.at - b.at);
  let call: ReturnType<typeof voiceCall> | null = null;
  const { read, off } = who.follow(() => { if (!who.now()) call?.end(who.gone); });
  const offs = [
    off,
    api.onItem((of, item) => { if (of !== who.id) return; if (early) early.push(item); else items = put(items, item); }),
    api.onCleared((of) => { if (of === who.id) { items = []; if (early) early = []; } }),
  ];
  try {
    const [list] = await Promise.all([who.chat(), read]);
    items = early.reduce(put, list); early = null;
    if (!who.now()) throw new Error(who.gone);
  } catch (e) { offs.forEach((f) => f()); throw e; }

  let known = who.now()!, raised = { id: known.need?.id, at: 0 }; // a question from before the call is in its opening
  const agent = (): VoiceAgent => {
    known = who.now() ?? known;
    const { need } = known;
    if (need && need.id !== raised.id) raised = { id: need.id, at: Date.now() };
    const tells = need && !(need.goesOn && Date.now() - raised.at > TELLS);
    // The turn it is at, or was last: what came after the last message it has begun with.
    const waits = (i: Item) => !!i.queued || !!i.sending, from = items.reduce((at, i, n) => (i.kind === "user" && !i.answer && !waits(i) ? n : at), -1), turn = items.slice(from + 1).filter((i) => !waits(i));
    const last = turn.filter((i) => i.kind === "mate" || i.kind === "error").at(-1), starting = from >= 0 && !turn.length && Date.now() - items[from].at < STARTS;
    return {
      instructions: known.instructions, voice: known.voice, before: [digest(items, known.name), need && `Waiting for the person's answer: ${need.words}`].filter(Boolean).join("\n\n"),
      open: who.open,
      // What it waits for its owner to do is told as a reply is.
      busy: !tells && (known.busy || starting || items.some(waits)),
      step: known.step,
      reply: tells ? need.words : last?.kind === "mate" ? last.text : "",
      failure: tells ? "" : known.failure || (last?.kind === "error" ? last.text : ""),
      send: who.send, stop: who.stop,
    };
  };
  call = voiceCall(wire, {
    agent, started, lines,
    ended: (why) => { offs.forEach((f) => f()); ended(why === "The call ended" ? (who.now() ?? known).blocked ?? why : why); }, // closed from the other side: out of credits, most likely
  });
  void call.connect();
  return call;
}
