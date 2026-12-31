import { beginHandshake, type Bytes, type Channel, type KeyPair, type Primitives } from "../../../web/src/lib/phone-link/noise";
import {
  MAX_FRAME,
  PATH,
  PATIENCE_MS,
  PING_MS,
  PROLOGUE,
  VERSION,
  type Call,
  type Calls,
  type FromMac,
  type FromPhone,
  type Hello,
  type News,
  type Welcome,
} from "../../../web/src/lib/phone-link/protocol";

// The phone's end of the phone link (apps/web/src/lib/phone-link/README.md):
// finds the Mac, proves who both are, asks, and hears the news. It keeps
// itself connected until it is closed. The socket, the clock and the
// cryptography are handed in, so tests/phone-on-mac-link.test.mjs runs it.

export type LinkState =
  /** For the first time, or right after the connection was lost. */
  | { at: "connecting" }
  /** The person has to allow this phone on the Mac. */
  | { at: "waiting" }
  | { at: "ready" }
  /** The Mac was not found. It is still looked for. */
  | { at: "offline" }
  /** "code": the QR code was used or is too old. "denied": the person said no on the Mac. "removed": it was allowed once. Over. */
  | { at: "refused"; why: "code" | "denied" | "removed" }
  /** The two speak different versions; which of them is behind. */
  | { at: "version"; update: "phone" | "mac" };

/** What a WebSocket is to this file. `data` is an ArrayBuffer, or it is not from the Mac. */
export type Socket = {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: Bytes): void;
  close(): void;
};
export type Clock = { now(): number; after(ms: number, run: () => void): unknown; cancel(timer: unknown): void };

export const realClock: Clock = {
  now: () => Date.now(),
  after: (ms, run) => setTimeout(run, ms),
  cancel: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** `message` is a sentence for the person. "lost" and "slow": the Mac may have done it all the same. */
export class AskError extends Error {
  readonly why: "offline" | "lost" | "slow" | "said";
  constructor(why: AskError["why"], message: string) {
    super(message);
    this.why = why;
  }
}

/** For a phone that has lost its key: only a new QR code helps, as when the Mac removed it. */
export const lockedOut: Link = {
  state: () => ({ at: "refused", why: "removed" }),
  ask: () => Promise.reject(new AskError("offline", SAID.offline)),
  wake: () => undefined,
  rest: () => undefined,
  close: () => undefined,
};

export type LinkOptions = {
  hosts: readonly string[];
  port: number;
  /** The Mac's public key. */
  key: Bytes;
  own: KeyPair;
  /** What the Mac calls this phone. */
  name: string;
  /** Of the QR code, from a phone that is new to the Mac. */
  code?: string;
  /** The host that worked last, tried before the others. */
  first?: string | null;
  primitives: Primitives;
  /** Opens a WebSocket that hands over what it receives as an ArrayBuffer. */
  socket(url: string): Socket;
  clock?: Clock;
  onState(state: LinkState): void;
  onNews(news: News): void;
  /** Where the Mac was found, and its name. */
  onFound?(host: string, name: string): void;
};

export type Link = {
  state(): LinkState;
  /** Rejects with an AskError. Nothing is asked twice, and nothing waits for a connection. */
  ask<C extends Call>(call: C, ...args: Parameters<Calls[C]>): Promise<ReturnType<Calls[C]>>;
  /** The app is on the screen again, or the person wants it tried now. */
  wake(): void;
  /** The app was put away: hangs up once what was asked is answered, so that the Mac sends notifications, until `wake`. */
  rest(): void;
  close(): void;
};

/** Between one host and the next: most of the time the first one answers. */
const STAGGER_MS = 250;
/** How long all hosts together have. */
const ATTEMPT_MS = 12_000;
/** How long one has to answer the handshake before the next one is tried. */
const HANDSHAKE_MS = 4_000;
/** After a failed attempt: the first, the second, and so on. The last one from then on. */
const PAUSES_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
/** A connection that lasted this long was a good one, and the pauses start again. */
const GOOD_MS = 10_000;
/** After the phone slept its connection may be dead without a word: this long for a sign of life. */
const WAKE_MS = 4_000;
const ASK_MS = 20_000;
/** A photo is far more than words, either way. Less than either end waits for a word of the other. */
const PHOTO_MS = 45_000;
/** How long answers are waited for once the app is put away: iOS stops it soon after. */
const REST_MS = 3_000;

const SAID = {
  offline: "Your Mac is offline.",
  lost: "The connection to your Mac was lost. Try again.",
  slow: "Your Mac did not answer in time. Try again.",
  lostSend: "The connection to your Mac was lost. Check whether your message arrived before you send it again.",
  slowSend: "Your Mac did not answer in time. Check whether your message arrived before you send it again.",
  long: "That is too long to send.",
};

const encode = (value: unknown): Bytes => new TextEncoder().encode(JSON.stringify(value));
const decode = (bytes: Bytes): unknown => JSON.parse(new TextDecoder().decode(bytes));

export function macLink(options: LinkOptions): Link {
  const { primitives, own, key, onState, onNews } = options;
  const clock = options.clock ?? realClock;
  const prologue = Uint8Array.from(PROLOGUE, (c) => c.charCodeAt(0));

  let state: LinkState = { at: "connecting" };
  let code = options.code;
  let first = options.first ?? null;
  /** Whether the Mac has let this phone in before. */
  let known = code === undefined;
  let failures = 0;
  let over = false;
  let resting = false;
  let pause: unknown = null;
  let dialing: { since: number; stop(): void } | null = null;
  let live: { socket: Socket; channel: Channel; since: number; heard: number; stop(): void } | null = null;
  let asked = 0;
  const waiting = new Map<number, { call: Call; done(value: unknown): void; fail(error: AskError): void; timer: unknown }>();

  const become = (next: LinkState) => {
    if (over || next.at === state.at) return;
    state = next;
    onState(next);
  };

  const drop = (socket: Socket) => {
    socket.onopen = socket.onmessage = socket.onclose = null;
    // One that is closed before it opened still says so.
    socket.onerror = () => undefined;
    try {
      socket.close();
    } catch {
      // It was closed already.
    }
  };

  const failAsked = () => {
    const all = [...waiting.values()];
    waiting.clear();
    for (const one of all) {
      clock.cancel(one.timer);
      one.fail(new AskError("lost", one.call === "send" ? SAID.lostSend : SAID.lost));
    }
  };

  const hangUp = () => {
    if (pause !== null) clock.cancel(pause);
    pause = null;
    dialing?.stop();
    dialing = null;
    live?.stop();
    live = null;
    failAsked();
  };

  const sleep = () => {
    if (over || state.at === "refused" || state.at === "version") return;
    hangUp();
    become({ at: "connecting" });
  };

  /** It does not try again by itself. */
  const finish = (last: LinkState) => {
    hangUp();
    become(last);
  };

  const later = () => {
    if (resting) return;
    if (pause !== null) clock.cancel(pause);
    pause = clock.after(PAUSES_MS[Math.min(failures, PAUSES_MS.length - 1)], dial);
    failures++;
  };

  const lost = () => {
    if (!live) return;
    const lasted = clock.now() - live.since;
    live.stop();
    live = null;
    become({ at: "connecting" });
    if (lasted >= GOOD_MS && !resting) {
      failures = 0;
      dial();
    } else later();
    failAsked();
  };

  // Every host is opened, one shortly after the other, but only one at a
  // time is spoken to: they are most likely all the same Mac, and the code of
  // the QR code works once.
  function dial() {
    pause = null;
    dialing?.stop();
    const hosts = first && options.hosts.includes(first) ? [first, ...options.hosts.filter((host) => host !== first)] : [...options.hosts];
    const sockets = new Map<Socket, string>();
    const open: Socket[] = [];
    const timers: unknown[] = [];
    let uncalled = hosts.length;
    let speaking: Socket | null = null;
    let patience: unknown = null;
    let ended = false;

    const stop = (keep?: Socket) => {
      ended = true;
      for (const timer of timers) clock.cancel(timer);
      if (patience !== null) clock.cancel(patience);
      for (const socket of sockets.keys()) if (socket !== keep) drop(socket);
      sockets.clear();
    };
    const failed = () => {
      stop();
      dialing = null;
      become({ at: "offline" });
      later();
    };
    const gone = (socket: Socket) => {
      if (ended || !sockets.delete(socket)) return;
      drop(socket);
      const at = open.indexOf(socket);
      if (at >= 0) open.splice(at, 1);
      if (speaking === socket) {
        speaking = null;
        clock.cancel(patience);
        patience = null;
      }
      if (!sockets.size && !uncalled) failed();
      else speak();
    };
    const speak = () => {
      if (ended || speaking) return;
      const socket = open.shift();
      if (!socket) return;
      speaking = socket;
      patience = clock.after(HANDSHAKE_MS, () => gone(socket));
      const hello: Hello = { v: VERSION, name: options.name, ...(code ? { code } : {}) };
      try {
        const shake = beginHandshake(primitives, own, key, prologue, encode(hello));
        socket.onmessage = ({ data }) => {
          let welcome: Welcome;
          let channel: Channel;
          try {
            if (!(data instanceof ArrayBuffer)) throw new Error("That is not an answer.");
            // Only the Mac with this key can have written it.
            const said = shake.finish(new Uint8Array(data));
            welcome = decode(said.payload) as Welcome;
            channel = said.channel;
          } catch {
            gone(socket);
            return;
          }
          const host = sockets.get(socket)!;
          stop(socket);
          dialing = null;
          answered(socket, channel, welcome, host);
        };
        socket.send(shake.first);
      } catch {
        gone(socket);
      }
    };
    const call = (host: string) => {
      uncalled--;
      let socket: Socket;
      try {
        socket = options.socket(`ws://${host}:${options.port}${PATH}`);
      } catch {
        if (!sockets.size && !uncalled) failed();
        return;
      }
      sockets.set(socket, host);
      socket.onopen = () => {
        open.push(socket);
        speak();
      };
      socket.onclose = socket.onerror = () => gone(socket);
    };

    dialing = { since: clock.now(), stop: () => stop() };
    timers.push(clock.after(ATTEMPT_MS, failed));
    hosts.forEach((host, i) => {
      if (i > 0) timers.push(clock.after(i * STAGGER_MS, () => call(host)));
    });
    call(hosts[0]);
  }

  function answered(socket: Socket, channel: Channel, welcome: Welcome, host: string) {
    if (welcome.status !== "ok" && welcome.status !== "waiting") {
      drop(socket);
      if (welcome.status === "refused") finish({ at: "refused", why: known ? "removed" : "code" });
      else finish({ at: "version", update: welcome.v > VERSION ? "phone" : "mac" });
      return;
    }
    first = host;
    let ping: unknown = null;
    let silence: unknown = null;
    const line = {
      socket,
      channel,
      since: clock.now(),
      heard: 0,
      stop() {
        clock.cancel(ping);
        clock.cancel(silence);
        drop(socket);
      },
    };
    live = line;
    const listen = () => {
      line.heard++;
      if (silence !== null) clock.cancel(silence);
      silence = clock.after(PATIENCE_MS, lost);
    };
    const pinging = () => {
      ping = clock.after(PING_MS, () => {
        pinging();
        say({ t: "ping" });
      });
    };
    socket.onclose = socket.onerror = lost;
    socket.onmessage = ({ data }) => {
      let message: FromMac;
      try {
        if (!(data instanceof ArrayBuffer) || data.byteLength > MAX_FRAME) throw new Error("That is not from the Mac.");
        message = decode(channel.read(new Uint8Array(data))) as FromMac;
      } catch {
        // Something was changed or is missing: nothing after it could be read either.
        lost();
        return;
      }
      listen();
      hear(message);
    };
    listen();
    pinging();
    if (!say({ t: "ready" })) return;
    options.onFound?.(host, welcome.name);
    if (welcome.status === "ok") allowed();
    else become({ at: "waiting" });
  }

  function allowed() {
    known = true;
    code = undefined;
    become({ at: "ready" });
  }

  function hear(message: FromMac) {
    if (message.t === "allowed") allowed();
    else if (message.t === "refused") finish({ at: "refused", why: known ? "removed" : "denied" });
    else if (message.t === "news") onNews(message.news);
    else if (message.t === "answer") {
      const one = waiting.get(message.id);
      if (!one) return;
      waiting.delete(message.id);
      clock.cancel(one.timer);
      if ("error" in message) one.fail(new AskError("said", message.error));
      else one.done(message.value);
      if (resting && !waiting.size) sleep();
    }
  }

  /** False: it did not go, and the connection is over. */
  function say(message: FromPhone, bytes = encode(message)): boolean {
    if (!live) return false;
    try {
      live.socket.send(live.channel.write(bytes));
      return true;
    } catch {
      lost();
      return false;
    }
  }

  const ask = (call: Call, ...args: unknown[]) =>
    new Promise<unknown>((done, fail) => {
      if (!live || state.at !== "ready") {
        fail(new AskError("offline", SAID.offline));
        return;
      }
      const id = ++asked;
      const message: FromPhone = { t: "ask", id, call, args };
      const bytes = encode(message);
      // Room for what the encryption adds.
      if (bytes.length > MAX_FRAME - 64) {
        fail(new AskError("said", SAID.long));
        return;
      }
      const timer = clock.after(call === "photo" || call === "photoOf" ? PHOTO_MS : ASK_MS, () => {
        waiting.delete(id);
        fail(new AskError("slow", call === "send" ? SAID.slowSend : SAID.slow));
      });
      waiting.set(id, { call, done, fail, timer });
      say(message, bytes);
    });

  // Not before the caller holds what this returns: the news may ask it something.
  pause = clock.after(0, dial);

  return {
    state: () => state,
    ask: ask as Link["ask"],
    wake() {
      if (over || state.at === "refused") return;
      resting = false;
      if (live) {
        const line = live;
        const before = line.heard;
        if (!say({ t: "ping" })) return;
        clock.after(WAKE_MS, () => {
          if (live === line && line.heard === before) lost();
        });
        return;
      }
      failures = 0;
      // One that began before the phone slept has sockets that are dead by now.
      if (dialing && clock.now() - dialing.since < WAKE_MS) return;
      if (pause !== null) clock.cancel(pause);
      become({ at: "connecting" });
      dial();
    },
    rest() {
      if (over || resting) return;
      resting = true;
      if (!live || !waiting.size) sleep();
      else
        clock.after(REST_MS, () => {
          if (resting) sleep();
        });
    },
    close() {
      if (over) return;
      over = true;
      hangUp();
    },
  };
}
