// What the iPhone app and the Mac app say to each other (README.md). Pure; tests/phone-link-protocol.test.mjs.

/** Of the messages below. A Mac and a phone with different ones say so and stop. */
export const VERSION = 1;
/** Mixed into the handshake, so that both ends mean this protocol. ASCII. */
export const PROLOGUE = "mates-phone-link/1";
export const PATH = "/phone";
/** The Mac listens here when it can, and keeps to the port it once had. */
export const DEFAULT_PORT = 47_821;
/** As large as one frame may be, either way. */
export const MAX_FRAME = 8_000_000;
/** The first frame, before anybody is known. */
export const MAX_FIRST_FRAME = 4_000;
/** Photos of one message. */
export const MAX_PHOTOS = 4;
/** One photo, a JPEG. In Base64 it is a third of what a frame may hold, so each goes in a frame of its own. */
export const MAX_PHOTO_BYTES = 1_500_000;
/** How long a QR code is good for. */
export const CODE_MS = 5 * 60_000;
/** The phone writes a `ping` this often; either end takes the other for gone after PATIENCE_MS without a word. */
export const PING_MS = 20_000;
export const PATIENCE_MS = 50_000;

/** Payload of the first handshake message. `code`: of the QR code, from a phone that is new to this Mac. */
export type Hello = { v: number; name: string; code?: string };
/**
 * Payload of the second. "ok": known here. "waiting": the person has to allow it on the Mac. "refused": not known, and the code is missing, used
 * or too old; the Mac closes. "version": the two do not speak the same version, and `v` is the Mac's; the Mac closes.
 */
export type Welcome = { v: number; name: string; status: "ok" | "waiting" | "refused" | "version" };

export type FromPhone =
  /** The first message after the handshake. */
  | { t: "ready" }
  | { t: "ping" }
  | { t: "ask"; id: number; call: Call; args: unknown[] };
export type FromMac =
  | { t: "pong" }
  /** The person allowed this phone: it may ask from now on. */
  | { t: "allowed" }
  /** The person did not allow it, or removed it. The Mac closes. */
  | { t: "refused" }
  | { t: "answer"; id: number; value: unknown }
  /** `error` is a sentence for the person. */
  | { t: "answer"; id: number; error: string }
  | { t: "news"; news: News };

/** Told as it happens to every phone that is allowed and connected. */
export type News =
  | { kind: "state"; state: PhoneState }
  /** Add the item, or replace the one with the same id. In order of `at`, which moves when a queued one has its turn. */
  | { kind: "item"; mateId: string; item: PhoneItem }
  | { kind: "cleared"; mateId: string };

/** Everything a phone may ask for. The Mac answers nothing else, and only about mates that live on it. */
export type Calls = {
  state(): PhoneState;
  /** The chat as the Mac's window opens it, the oldest first. */
  chat(mateId: string): PhoneItem[];
  /** Reads what was said before the first item, which arrives as news. False: that was the beginning. */
  older(mateId: string): boolean;
  /** `photos`: the keys of `photo`, for a mate with `photos`. With one, the text may be empty. */
  send(mateId: string, text: string, photos?: string[]): null;
  /** One photo ahead of the message it goes with, a JPEG in Base64. `key`: a word of the phone's own. The Mac forgets it after two minutes. */
  photo(key: string, data: string): null;
  /** A photo of a message, by its name in `readPhotos`, in Base64. */
  photoOf(mateId: string, name: string): string;
  /** What this mate may run on now. Only for a mate with `model`. */
  models(mateId: string): PhoneModels;
  /** One of `models`. Without `effort` it keeps the one it has, where the model knows it. */
  setModel(mateId: string, pick: { on: string; id: string; effort?: string }): null;
  stop(mateId: string): null;
  seen(mateId: string): null;
  /** A need that is gone was answered already, and is no error. */
  answer(needId: string, reply: { answer: "yes" | "always" | "no"; text?: string }): null;
  /** The mate whose chat is on the phone's screen, or null. */
  inView(mateId: string | null): null;
  /** Its Expo push token, or null to be told nothing any more. `words`: whether a notification may say what the mate said. */
  notify(token: string | null, words: boolean): null;
  /** The phone leaves: the Mac forgets it, and closes. */
  leave(): null;
};
export type Call = keyof Calls;
export const CALLS: readonly Call[] = ["state", "chat", "older", "send", "stop", "seen", "answer", "inView", "notify", "leave", "photo", "photoOf", "models", "setModel"];

/** Parts of the Mac's `State`, `Mate`, `Item` and `Need` (apps/desktop/src/types.ts) that a phone draws. */
export type PhoneMate = {
  id: string;
  name: string;
  job: string;
  /** Its character: "penguin", or an older "penguin:blue". */
  face: string;
  status: "idle" | "working" | "waiting";
  doing: string | null;
  since: number | null;
  unread: boolean;
  /** Why it cannot be written to now, in a sentence, or null. */
  problem: string | null;
  /** The last thing it or its owner said, in one line, or null. */
  last: { text: string; at: number } | null;
  /** It can be sent photos now. Missing: it cannot, or its Mac has an older version. */
  photos?: true;
  /** What it runs on. Missing: it cannot be chosen from here, or its Mac has an older version. */
  model?: { name: string; provider: string };
};
/** By what runs them: "cloud", or a tool on the Mac. The chosen model has `effort`, how hard it thinks, where that is known. */
export type PhoneModel = { id: string; name: string; provider: string; older?: true; chosen?: true; efforts?: { id: string; name: string }[]; effort?: string };
export type PhoneModels = { on: string; name: string; models: PhoneModel[] }[];
export type PhoneItem = {
  id: string;
  at: number;
  kind: "user" | "mate" | "step" | "error" | "note" | "job";
  text: string;
  queued?: boolean;
  /** The routine that started this turn, by name. */
  routine?: string;
  /** The message this one answers. */
  reply?: { id: string; kind: "user" | "mate"; text: string };
};
export type PhoneNeed = {
  id: string;
  mateId: string;
  at: number;
  /** "takeover" can only be done at the Mac. */
  kind: "approve" | "question" | "takeover";
  title: string;
  site?: string;
  /** The mate's own reason, in its words: say that the mate said it. */
  why?: string;
  /** What "always" would allow from now on. null or missing: it cannot be offered. */
  always?: string | null;
  fields?: { label: string; value: string }[];
  choices?: string[];
};
export type PhoneState = { mac: string; mates: PhoneMate[]; needs: PhoneNeed[] };

// ---- photos in a message ----

const PHOTOS = /(?:^|\n\n)Photos? in your folder: (Photos\/[\w-]+\.jpg(?:, Photos\/[\w-]+\.jpg)*)$/;
/** The message as the mate reads it. It is its text that says where the photos are, so an older phone shows that. `files`: in the mate's folder. */
export const withPhotos = (words: string, files: readonly string[]): string =>
  `${words}${words ? "\n\n" : ""}${files.length > 1 ? "Photos" : "Photo"} in your folder: ${files.join(", ")}`;
/** The words of a message, and the names its photos have for `photoOf`. */
export function readPhotos(text: string): { words: string; names: string[] } {
  const found = PHOTOS.exec(text);
  return found ? { words: text.slice(0, found.index), names: found[1].split(", ").slice(0, MAX_PHOTOS).map((file) => file.slice("Photos/".length)) } : { words: text, names: [] };
}

// ---- the QR code ----

/** What a QR code of the Mac says. `hosts`: where it may be found, the likeliest first. `key`: its public key, base64url. */
export type Invite = { name: string; hosts: string[]; port: number; key: string; code: string };

const KEY = /^[\w-]{43}$/;
const CODE = /^[\w-]{22,64}$/;
/** A name or an IPv4 address: nothing with a path, a port or a login in it. */
const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i;

/** `scheme`: the iPhone app's own, so that its camera opens it too. */
export function inviteUrl({ name, hosts, port, key, code }: Invite, scheme = "mates"): string {
  const said = Object.entries({ n: name, h: hosts.join(","), p: String(port), k: key, c: code });
  return `${scheme}://mac?${said.map(([word, value]) => `${word}=${encodeURIComponent(value)}`).join("&")}`;
}

/** Null when it is something else, or not whole. */
export function readInvite(text: string): Invite | null {
  const found = /^[a-z][a-z0-9+.-]*:\/\/mac\/?\?([^#]*)$/i.exec(text.trim());
  if (!found || text.length > 2_000) return null;
  const said = new Map<string, string>();
  try {
    for (const part of found[1].split("&")) {
      const at = part.indexOf("=");
      if (at > 0) said.set(part.slice(0, at), decodeURIComponent(part.slice(at + 1)));
    }
  } catch {
    return null;
  }
  const hosts = (said.get("h") ?? "").split(",").filter(Boolean);
  const port = Number(said.get("p"));
  const key = said.get("k") ?? "";
  const code = said.get("c") ?? "";
  const name = (said.get("n") ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!hosts.length || hosts.length > 8 || !hosts.every((host) => HOST.test(host))) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65_535 || !KEY.test(key) || !CODE.test(code)) return null;
  return { name: name || "Your Mac", hosts, port, key, code };
}
