import type { Calls, News, PhoneItem, PhoneModels, PhoneState } from "../../../web/src/lib/phone-link/protocol";
import { NO_CHAT, readAgain, restState, toKeep, withItem, type Chat } from "./chats";
import { AskError, realClock, type Clock, type Link, type LinkState } from "./link";

// The Mac as the screens see it: the connection, the mates, and their
// chats, from the news and from what the phone keeps for when the Mac is
// offline. The connection and the place it is kept in are handed in, so
// tests/phone-on-mac-chats.test.mjs runs it.

export type Snapshot = {
  link: LinkState;
  /** Whether the person agreed to where what they write goes (ai-notice.tsx). Until then nothing goes to a mate. */
  agreed: boolean;
  /** Whether what is shown is true now. It stays so for the moment the phone takes to find the Mac again, so that nothing jumps. */
  here: boolean;
  /** Null: nothing is known yet. Offline, the one kept from before. */
  state: PhoneState | null;
  chats: Readonly<Record<string, Chat>>;
};

/** Where the last of it is kept, for when the Mac is offline. */
export type Keep = {
  state(): PhoneState | null;
  chat(mateId: string): PhoneItem[] | null;
  keepState(state: PhoneState): void;
  /** Null: nothing of it any more. */
  keepChat(mateId: string, items: readonly PhoneItem[] | null): void;
};

/** The person's yes to the notice, kept with the pairing. */
export type Consent = { given(): boolean; give(): Promise<void> };

export type Notify = { token: string; words: boolean };

export type Session = {
  get(): Snapshot;
  subscribe(heard: () => void): () => void;
  /** The person agreed. Rejects when that could not be kept, and then they did not. */
  agree(): Promise<void>;
  /** Reads a mate's chat, at once from what is kept and then from the Mac. */
  open(mateId: string): void;
  /** False: that was the beginning. */
  older(mateId: string): Promise<boolean>;
  /** This and `answer` are refused before the person agreed: both give a mate something to work with. */
  /** `photos`: each a JPEG in Base64, for a mate whose Mac takes them (`PhoneMate.photos`). They go first, one after the other. */
  send(mateId: string, text: string, photos?: readonly string[]): Promise<null>;
  /** A photo of a message, in Base64. */
  photoOf(mateId: string, name: string): Promise<string>;
  /** For a mate with `PhoneMate.model`. */
  models(mateId: string): Promise<PhoneModels>;
  setModel(mateId: string, pick: Parameters<Calls["setModel"]>[1]): Promise<null>;
  stop(mateId: string): Promise<null>;
  answer(needId: string, reply: Parameters<Calls["answer"]>[1]): Promise<null>;
  /** The mate whose chat is on the screen, or null. The Mac is told again whenever it is found again. */
  inView(mateId: string | null): void;
  /** Where the Mac sends notifications, or null for nowhere; told again as `inView` is. Not called: the Mac keeps to what it knows. */
  notify(to: Notify | null): void;
  /** The app is on the screen again. */
  wake(): void;
  /** The app was put away. What is still to be kept is written down. */
  rest(): void;
  /** The Mac forgets this phone. */
  leave(): Promise<void>;
  /** Nothing is kept from here on. */
  close(): void;
};

/** What is said comes in many small pieces; it is written down once it has been quiet for this long. */
const KEEP_MS = 1_500;
/** Older items arrive one by one, by the hundred: what comes within this is drawn together. */
const TOGETHER_MS = 40;
/** Finding the Mac again takes less than this when all is well. */
const GRACE_MS = 2_500;
/** As many chats are read ahead, so that they are there when the Mac is not. */
const AHEAD = 10;

export function macSession({
  connect,
  keep,
  consent,
  clock = realClock,
}: {
  connect(events: { onState(state: LinkState): void; onNews(news: News): void }): Link;
  keep: Keep;
  consent: Consent;
  clock?: Clock;
}): Session {
  let now: Snapshot = { link: { at: "connecting" }, agreed: consent.given(), here: false, state: keep.state(), chats: {} };
  let view: string | null = null;
  let lastSeen = "";
  let notifying: Notify | null | undefined;
  let closed = false;
  let writing: unknown = null;
  let stateChanged = false;
  let resting = false;
  let grace: unknown = null;
  const changed = new Set<string>();
  const heard = new Set<() => void>();
  /** The chats being read, each with what arrived since it was asked for. */
  const reading = new Map<string, PhoneItem[]>();
  /** Items that were heard and not drawn yet, in the order they came. */
  let heardItems: { mateId: string; item: PhoneItem }[] = [];
  let drawing: unknown = null;
  /** Grows with every connection: an answer from an earlier one is not of this one. */
  let connections = 0;
  let photosSent = 0;

  const set = (next: Partial<Snapshot>) => {
    if (closed) return;
    now = { ...now, ...next };
    for (const hear of [...heard]) hear();
  };

  const drawItems = () => {
    if (drawing !== null) clock.cancel(drawing);
    drawing = null;
    const news = heardItems;
    heardItems = [];
    const chats = { ...now.chats };
    for (const mateId of new Set(news.map((one) => one.mateId))) {
      const chat = chats[mateId];
      // One that was not read has a hole before these; it is read whole when it is opened.
      if (!chat?.fresh) continue;
      chats[mateId] = { ...chat, items: news.filter((one) => one.mateId === mateId).reduce((items, { item }) => withItem(items, item), chat.items) };
      changed.add(mateId);
      keepLater();
    }
    if (news.length) set({ chats });
  };

  const endGrace = () => {
    if (grace !== null) clock.cancel(grace);
    grace = null;
  };
  /** The Mac is being looked for again: for a moment nothing is said of it. */
  const beginGrace = () => {
    if (resting || !now.here) return;
    grace ??= clock.after(GRACE_MS, () => {
      grace = null;
      set({ here: now.link.at === "ready" });
    });
  };

  const flush = () => {
    drawItems();
    if (writing !== null) clock.cancel(writing);
    writing = null;
    if (closed) return;
    if (stateChanged && now.state) keep.keepState(restState(now.state));
    stateChanged = false;
    for (const mateId of changed) {
      const items = now.chats[mateId]?.items;
      if (items) keep.keepChat(mateId, items.length ? toKeep(items) : null);
    }
    changed.clear();
  };
  const keepLater = () => {
    if (writing !== null) clock.cancel(writing);
    writing = clock.after(KEEP_MS, flush);
  };

  const setChat = (mateId: string, chat: Chat) => {
    set({ chats: { ...now.chats, [mateId]: chat } });
    if (chat.fresh) {
      changed.add(mateId);
      keepLater();
    }
  };
  /** The chat as the phone has it, from what is kept the first time. */
  const chatOf = (mateId: string): Chat => {
    const chat = now.chats[mateId];
    if (chat) return chat;
    const items = keep.chat(mateId);
    return items ? { items, hasOlder: false, fresh: false } : NO_CHAT;
  };

  const read = async (mateId: string) => {
    if (now.link.at !== "ready" || reading.has(mateId) || now.chats[mateId]?.fresh) return;
    const mine = connections;
    const news: PhoneItem[] = [];
    reading.set(mateId, news);
    try {
      const items = await link.ask("chat", mateId);
      drawItems();
      if (mine === connections) setChat(mateId, readAgain(chatOf(mateId), items, news));
    } catch {
      // What is kept stays; it is read when the chat is opened again, or the Mac is found again.
    } finally {
      if (reading.get(mateId) === news) reading.delete(mateId);
    }
  };

  const seen = (state: PhoneState | null) => {
    const mate = state?.mates.find((one) => one.id === view);
    if (!mate?.unread || now.link.at !== "ready") return;
    // Once for each thing it said: the answer is a new state, which would ask again.
    const what = `${connections} ${mate.id} ${mate.last?.at}`;
    if (what === lastSeen) return;
    lastSeen = what;
    link.ask("seen", mate.id).catch(() => undefined);
  };

  const setState = (state: PhoneState) => {
    // What a mate that was deleted on the Mac had said is not kept either.
    for (const { id } of now.state?.mates ?? []) if (!state.mates.some((mate) => mate.id === id)) keep.keepChat(id, null);
    set({ state });
    stateChanged = true;
    keepLater();
    seen(state);
  };

  /** One chat after the other, those talked to last first, and only what the phone does not have yet. */
  const readAhead = async (state: PhoneState) => {
    const mine = connections;
    const recent = state.mates.filter((mate) => mate.last).sort((a, b) => b.last!.at - a.last!.at);
    for (const mate of recent.slice(0, AHEAD)) {
      if (closed || mine !== connections || now.link.at !== "ready") return;
      const items = chatOf(mate.id).items;
      if ((items[items.length - 1]?.at ?? 0) < mate.last!.at) await read(mate.id);
    }
  };

  const found = async () => {
    const mine = connections;
    if (view) {
      void read(view);
      link.ask("inView", view).catch(() => undefined);
    }
    if (notifying !== undefined) tellNotify();
    try {
      const state = await link.ask("state");
      if (mine !== connections) return;
      setState(state);
      await readAhead(state);
    } catch {
      // It comes as news with the next thing that happens.
    }
  };

  const tellNotify = () => {
    if (now.agreed && now.link.at === "ready" && notifying !== undefined) link.ask("notify", notifying?.token ?? null, notifying?.words ?? false).catch(() => undefined);
  };

  /** Only what the person agreed to goes on to a mate, whatever a screen asks for. */
  const ifAgreed = (ask: () => Promise<null>): Promise<null> =>
    now.agreed ? ask() : Promise.reject(new AskError("said", "Agree first to where your messages go."));

  const link = connect({
    onState(state) {
      if (state.at === "ready") {
        connections++;
        endGrace();
        drawItems();
        reading.clear();
        // What was missed is not known: every chat is read again when it is next looked at.
        const chats = Object.fromEntries(Object.entries(now.chats).map(([id, chat]) => [id, { ...chat, fresh: false }]));
        set({ link: state, here: true, chats });
        void found();
      } else if (state.at === "connecting") {
        set({ link: state });
        beginGrace();
      } else {
        endGrace();
        set({ link: state, here: false });
      }
    },
    onNews(news) {
      if (news.kind === "state") {
        setState(news.state);
      } else if (news.kind === "item") {
        reading.get(news.mateId)?.push(news.item);
        heardItems.push(news);
        drawing ??= clock.after(TOGETHER_MS, drawItems);
      } else {
        reading.get(news.mateId)?.splice(0);
        heardItems = heardItems.filter(({ mateId }) => mateId !== news.mateId);
        setChat(news.mateId, { items: [], hasOlder: false, fresh: true });
      }
    },
  });

  now = { ...now, link: link.state() };

  return {
    get: () => now,
    subscribe(hear) {
      heard.add(hear);
      return () => heard.delete(hear);
    },
    async agree() {
      await consent.give();
      set({ agreed: true });
      tellNotify();
    },
    open(mateId) {
      if (!now.chats[mateId]) set({ chats: { ...now.chats, [mateId]: chatOf(mateId) } });
      void read(mateId);
    },
    async older(mateId) {
      const more = await link.ask("older", mateId);
      drawItems();
      const chat = now.chats[mateId];
      if (chat && !more) set({ chats: { ...now.chats, [mateId]: { ...chat, hasOlder: false } } });
      return more;
    },
    send: (mateId, text, photos = []) =>
      ifAgreed(async () => {
        if (!photos.length) return link.ask("send", mateId, text);
        const keys: string[] = [];
        for (const photo of photos) {
          const key = `photo-${clock.now().toString(36)}-${++photosSent}`;
          await link.ask("photo", key, photo);
          keys.push(key);
        }
        return link.ask("send", mateId, text, keys);
      }),
    photoOf: (mateId, name) => link.ask("photoOf", mateId, name),
    models: (mateId) => link.ask("models", mateId),
    setModel: (mateId, pick) => link.ask("setModel", mateId, pick),
    stop: (mateId) => link.ask("stop", mateId),
    answer: (needId, reply) => ifAgreed(() => link.ask("answer", needId, reply)),
    inView(mateId) {
      if (view === mateId) return;
      view = mateId;
      lastSeen = "";
      if (now.link.at !== "ready") return;
      link.ask("inView", mateId).catch(() => undefined);
      seen(now.state);
    },
    notify(to) {
      notifying = to;
      tellNotify();
    },
    wake() {
      resting = false;
      if (now.link.at !== "ready") beginGrace();
      link.wake();
    },
    rest() {
      resting = true;
      endGrace();
      flush();
      link.rest();
    },
    async leave() {
      if (now.link.at === "ready") await link.ask("leave");
    },
    close() {
      flush();
      if (writing !== null) clock.cancel(writing);
      if (drawing !== null) clock.cancel(drawing);
      endGrace();
      closed = true;
      heard.clear();
      link.close();
    },
  };
}
