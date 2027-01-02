// The contract between the window and the main process (docs/mates-desktop.md). preload.cjs is the
// other side of `Api`: change the document first, then both.

import type { VoiceOffer } from "../../web/src/lib/mate-chat/voice-call";
import type { AssigneeInput, BoardPeople, BoardVisibility, Card as ServedCard, CardWork, Project, Who } from "./projects/board";

export type Agent = "claude" | "codex";

/** Where a mate lives and works: on this Mac with the person's own Claude or ChatGPT plan, or in Mates Cloud. Both are in every list, side by side. */
export type Home = "mac" | "cloud";

/**
 * Where a mate may run, chosen when it is made. "dynamic": on either, switched at any time in the same chat, and on the web too while
 * somebody is signed in. "mac": never anywhere but this Mac. "cloud": only in Mates Cloud. A pick the host does not allow is refused.
 */
export type Host = "dynamic" | "mac" | "cloud";

/**
 * What a mate may do before it asks. "ask": every step that matters. "edits": only what leaves, such as sending,
 * buying or deleting. "auto": only paying, deleting and giving someone access. "full": it never asks for approval.
 * Its questions and sign-ins come in all four. Only the window changes it, never the mate.
 */
export type Approval = "ask" | "edits" | "auto" | "full";

export type Effort = { id: string; name: string };

/** A model of Claude Code or Codex, as the installed tool itself lists it. */
export type AgentModel = {
  id: string;
  name: string;
  /** What a mate with no `model` runs on. */
  default?: true;
  /** One the tool keeps for those who want it, below its own first choices. */
  older?: true;
  /** How hard it may think, the least first. Empty: it is not for choosing. */
  efforts: Effort[];
  /** The one it takes when none is chosen. Missing: the tool does not say. */
  effort?: string;
  /** Missing: it has no Fast. `note`: what Fast costs, for the hover. */
  fast?: { note?: string };
  /** The version of the tool it needs, newer than the one installed ("2.1.350"). It cannot be chosen before that. */
  needs?: string;
};
/** `models` is empty until read, and where the tool is missing or too old to say. `update`: the command that updates it. */
export type AgentModels = { models: AgentModel[]; version?: string; update?: string };

/** What a mate's own avatar is drawn doing. Waiting, offline and working in a list are marks over "standing". */
export type AvatarState = "standing" | "laptop" | "phone";
/** A mate's own avatar. Each picture is square, cut out, and an address the window can draw; one that is not made is `standing`'s. */
export type MateAvatar = { id: string } & Record<AvatarState, string>;
/** What makes the pictures: the person's ChatGPT plan through Codex on this Mac, or Mates Cloud. */
export type AvatarMaker = "chatgpt" | "cloud";
export type AvatarReference = { type: "image/png" | "image/jpeg" | "image/webp"; bytes: Uint8Array };
/** An avatar while it is made. `error` is one plain sentence for the person: it failed, the credits are used up, or the plan is at its limit. */
export type AvatarMaking = {
  avatarId: string;
  /** "drafting" its drafts, "drafted" with one to pick, "making" its states. */
  status: "drafting" | "drafted" | "making" | "ready" | "failed";
  error?: string;
  /** Up to four, in place: null is one that is not there yet, or did not work. */
  drafts: (string | null)[];
  states: Record<AvatarState, { status: "making" | "ready" | "failed"; url?: string; error?: string }>;
};
export type AvatarsApi = {
  /** The ones that can be used now, the one to begin with first. */
  makers(): Promise<AvatarMaker[]>;
  /** Resolves with its id at once; the rest comes through `on`. */
  start(ask: { words: string; references: AvatarReference[]; by: AvatarMaker }): Promise<string>;
  /** Pictures the person chose, square PNGs, as the avatar: one at least, which the others then are too. Nothing is made. */
  own(pictures: Partial<Record<AvatarState, Uint8Array>>): Promise<MateAvatar>;
  /** New drafts in the place of the old, by the same maker. */
  redraft(id: string, ask: { words: string; references: AvatarReference[] }): Promise<void>;
  /** `pick`: its place in `drafts`. Another may be chosen after it. */
  choose(id: string, pick: number): Promise<void>;
  again(id: string, state: AvatarState): Promise<void>;
  /** One that no mate has. */
  drop(id: string): Promise<void>;
  on(cb: (avatar: AvatarMaking) => void): Off;
};

export type Mate = {
  /** Unique across both homes. Every call that begins with a mate's id finds its home by it. */
  id: string;
  /** Where its next message is answered. */
  home: Home;
  /** This Mac stands in for Mates Cloud, which was picked and is out of reach: `home` is "mac" until it is back. A pick by the person ends it. */
  away?: "cloud";
  /** Mates Cloud went out of reach in the middle of something for this mate: a message is refused until it is back, or until `Api.standIn`. */
  held?: boolean;
  host: Host;
  /** Where it lives: both, once it has a side on both: a "dynamic" one made here gets its Casuro side by itself, moments later. The two have one chat, name and job, and removing the mate removes both. One that cannot be reached for now, signed out, is not in here. */
  sides: Home[];
  /** What Remove takes it from: `sides`, and one that cannot be reached for now, which goes at the next chance. */
  removes: Home[];
  /** What this mate has. `useCan(mateId)` in the window. */
  can: Can;
  name: string;
  job: string;
  /** Its character, also while it has an `avatar`: what is drawn if that one cannot be. */
  face: string;
  /** Its own avatar. Its pictures change as they are made. */
  avatar?: MateAvatar | null;
  /** Its voice on a call, of web/src/lib/mate-chat/voices.ts. Missing: none was picked, or the server knows none. */
  voice?: string;
  /** What it runs on, on this Mac. Means nothing where it has a `model`. */
  agent: Agent;
  /** The Template it was made from. */
  template: string | null;
  createdAt: number;
  status: "idle" | "working" | "waiting";
  doing: string | null;
  /** When its running turn began. */
  since: number | null;
  unread: boolean;
  /** What of it could not be opened, and where its file still is; null when all is well. It can only be removed, or its chat cleared. */
  problem?: string | null;
  /** In the cloud, which of `State.cloud.models` it runs on: every cloud mate has one. On this Mac, which of `State.agentModels[agent].models`; missing: the tool's own default. */
  model?: string;
  /** In the cloud, its model when that has been switched off for the organization since: it is not in `State.cloud.models`, cannot be picked again, and the mate stays on it until another is picked. */
  modelOff?: Model;
  /** One of its model's `efforts`. Missing: the model's own default. */
  effort?: string;
  fast?: boolean;
  /** Missing where `can.approvals` is empty. */
  approval?: Approval;
  /** How full its conversation is, in tokens. Missing: not known, and no ring. */
  context?: { used: number; of: number };
};

export type OutsideKind = "grok_bot" | "muse" | "dots";
/** A task an outside agent (Grok Bot, Muse, Dots) got from a mate, from the moment it was sent. `result` is markdown, the other texts are plain. */
export type OutsideJob = {
  /** The agent's name, as its owner calls it. */
  agent: string;
  /** null: the agent was removed, or is of a kind this app does not know. */
  kind: OutsideKind | null;
  /** The first line of the task. */
  title: string;
  state: "submitted" | "working" | "completed" | "rejected" | "failed" | "canceled";
  /** When the agent took it, or before that when it was sent. */
  startedAt?: number;
  /** All of what was sent. */
  task?: string;
  /** What the agent answered. */
  result?: string;
  /** Why it did not get done. */
  reason?: string;
  cardId?: string;
  approvalId?: string;
};

/** A mate as the one file that is shared. `text`: as the mate is now. `start`: what its owner begins with, a copy the mate prepared or what is out, if there is one. */
export type MateCopy = { text: string; start: string; shared: boolean };
export type Item = {
  id: string;
  at: number;
  /** "note" is the app speaking. "job" is a task an outside agent has: `job` says how it goes, and `text` is its title. Its id is `job:` and the approval's or the card's id, so each task has one item. */
  kind: "user" | "mate" | "step" | "error" | "note" | "job";
  text: string;
  job?: OutsideJob;
  /** On a "step": the app it was about, by its id here or in Mates Cloud. It may be deleted since. */
  app?: string;
  /** On a "step": the mate made its copy to share ready. On words of another Mac: it had done so there. */
  share?: true;
  /** On a "user" item: nobody wrote it. News that started this turn, such as an outside agent's result, for the mate alone. The turn is shown, this is not. */
  event?: true;
  queued?: boolean;
  /** Kept on this Mac, and not known to have reached Mates Cloud yet. It goes by itself. */
  sending?: true;
  /** The name of the other Mac it was said on. */
  on?: string;
  /** What a person said to a question the mate asked in the middle of its turn. */
  answer?: boolean;
  /** The message this one answers, with its words as they were, cut at 2,000 characters. Its item may be gone. */
  reply?: { id: string; kind: "user" | "mate"; text: string };
  /** The routine that started this turn, by name; the text is its task. */
  routine?: string;
};

export type Need = {
  id: string;
  mateId: string;
  at: number;
  kind: "approve" | "question" | "takeover";
  title: string;
  site?: string;
  /** The mate's own reason, in its words: say that the mate said it. The rest is what the app read itself. */
  why?: string;
  /** approve: what "always" would allow from now on, in words for the label beside its box; with `outside`, "always" has a button of its own. null or missing: it cannot be offered. */
  always?: string | null;
  fields?: { label: string; value: string }[];
  choices?: string[];
  /** approve: a task for an agent outside Casuro. The field "Message" is all of what would be sent, and the buttons say so; any other, as who sees it, is a line under it. */
  outside?: { agent: string; kind: OutsideKind | null };
};

/** "always" only when the need offers it. */
export type Answer = "yes" | "always" | "no";

/** What its owner lets a mate do without asking again: open a site, or press one button on it. */
export type Known = { site: string; button?: string };

/** `every` is "minutes", "day", "weekday" or a day's name in lower case; `at` is "HH:MM". */
export type Schedule = { every: "minutes"; minutes: number } | { every: string; at: string };

export type Routine = {
  id: string;
  name: string;
  task: string;
  schedule: Schedule;
  said: string;
  paused: boolean;
  nextAt: number;
  lastAt?: number;
  /** Where it runs, of a mate with two sides. One on this Mac can be written and started by hand also while the mate is on the other side. */
  home?: Home;
};

export type AgentStatus = { installed: boolean; ok: boolean; reason?: string };


/** The server the person signs in to: Mates Cloud, or their own (`own`). `name`: what it is called wherever this app speaks of it; that of their own is its organization's, and changes with it. Missing: Mates Cloud. */
/** `browser`: one of the person's own that is signed in to in the browser. Without it: with an email and its password, in Settings. */
export type CloudServer = { name: string; url: string; own: boolean; browser?: true };

/** Who is signed in to Mates Cloud. */
export type Account = {
  /** Who this is on a project's board. Missing: not known yet. */
  userId?: string;
  name: string;
  email: string;
  picture: string | null;
  /** The organization its mates are in, and every one the person may switch to. */
  workspace: string;
  /** Its logo, as `picture` is: a data address. null: it has none, or it has not been read. */
  workspacePicture: string | null;
  workspaces: { id: string; name: string }[];
  workspaceId: string;
  /** An owner or an admin of it. Missing: not known yet. */
  admin?: boolean;
  /** What is left to spend, in the server's own words ("12,400 credits left"). null: not known yet. */
  credits: string | null;
  /** Why a message would be refused now ("Out of credits"), or null. */
  blocked: string | null;
  /** Why no voice call can be made on this server (it has no key for them), or null. */
  callsOff: string | null;
  /** There is no organization yet, and it may be asked for again (`makeOrganization`). */
  retry?: boolean;
  /** What the person can do about `blocked` on the server's own page, as a button says it (`takeStep`). */
  step?: string;
};

/** What a mate has. A part that is false is not drawn. */
export type Can = {
  /** It runs on Claude Code or Codex, and can change between them. */
  agents: boolean;
  /** It runs on a model picked from `State.cloud.models`. */
  models: boolean;
  /** `browser`: the mate's page in a view of this app. */
  browser: boolean;
  /** Its own computer, watched and taken over. */
  computer: boolean;
  phone: boolean;
  notes: boolean;
  files: boolean;
  /** Routines are listed, paused and removed everywhere; written and started by hand only where this is true. */
  writeRoutines: boolean;
  clearChat: boolean;
  /** What was allowed for good, and forgetting it. */
  known: boolean;
  /** The approval modes to choose from. Empty: no button. */
  approvals: Approval[];
};

/**
 * How Mates Cloud stands. "signing-in": the person is in their browser. "connecting" and "offline": its mates
 * are as last seen, and catch up by themselves; one that is not in the list yet may still come, so nothing
 * of it is forgotten before "ready". "ended": the person signed out, or the sign-in ended by itself. Everything is as last seen, `account`
 * included, for viewing only, until the person signs in; it stays so during "signing-in". "signed-out": nobody is known on this Mac.
 */
export type Link = "ready" | "connecting" | "offline" | "signed-out" | "signing-in" | "ended";

/** `efforts`: how hard it may think, the least first. Missing or empty: it is not for choosing, as with Auto. */
export type Model = { id: string; name: string; provider: string; efforts?: Effort[]; /** Not one of its maker's current ones: found by searching. */ older?: true };

/** What is new in a version, in plain words: an entry of apps/web/src/lib/mac-release-notes.json. */
export type ReleaseNote = { version: string; title: string; text: string; url: string; picture?: string };
/** A newer version of the app. `percent`: how much of it is here, while it downloads. `notes`: from the feed, as it says it. `waiting`: the restart comes once the mates on this Mac are done. `newest`: the person asked, and this is the newest. */
export type Update = { state: "none" | "checking" | "downloading" | "ready" | "failed"; version?: string; percent?: number; notes?: ReleaseNote; waiting?: true; newest?: true };

export type Voice = { id: string; name: string };
/** Sound of a message being read out loud, one channel, or how it ended. Before the first ever: how much of the voices was fetched, 0 to 1. `id` as in `SpeechApi.start`. */
export type Spoken = { id: string; progress: number } | { id: string; sampleRate: number; pcm: Float32Array<ArrayBuffer> } | { id: string; end: true } | { id: string; error: string };
export type SpeechApi = {
  /** Reads a message out loud, in place of the one before. `id`: a new one each time. What it says comes through `onSpeech`. */
  start(message: { id: string; text: string; voice?: string }): Promise<void>;
  stop(id: string): Promise<void>;
  /** Takes the fetched voices off this Mac. */
  remove(): Promise<void>;
  onSpeech(cb: (news: Spoken) => void): Off;
};

/** What Wingmate's bar shows (electron/mac-control.cjs). Closed, there is only `on`. */
export type Wingmate = {
  on: boolean;
  /** It listens, works or is about to. Missing: it is closed, or only says why it could not go on. */
  live?: true;
  /** Whether Control+Option+Space is its own. Only the window is told; the bar is not. */
  shortcut?: boolean;
  phase?: "downloading" | "starting" | "listening" | "working" | "asking" | "allow" | "done" | "failed";
  /** What was heard, the step, the question or why it failed. What it answers is not here: the program shows that beside the pointer. */
  text?: string;
  /** While it is fetched, 0 to 1. */
  progress?: number;
  /** What macOS has to allow next. */
  what?: "microphone" | "accessibility" | "input" | "screen";
  /** While it works: `text` is what the person says meanwhile, not the step. */
  words?: true;
  /** The display the step is on, where the program said so. */
  display?: number;
  /** In a lesson: the step it is at, from 0, and what to do in it. `over`: all of it is done. */
  lesson?: { title: string; at: number; of: number; do: string; over?: true };
};
/** What Wingmate can teach: a Markdown file (electron/lessons.cjs). `steps`: how many are found in its `body`. */
export type LessonDraft = { title: string; description: string; body: string };
/** One behind a link, `steps` as they are read. */
export type LessonFound = LessonDraft & { steps: string[] };
export type Lesson = LessonDraft & { id: string; steps: number; updatedAt: number };
/** Its text on the screen. `stay`: seconds an answer stays, 0 until the next one. */
export type WingmateText = { size: "small" | "medium" | "large"; stay: 10 | 30 | 0 };
/** With what the bar grows from, in pixels. No `width`: that display has no notch, and it hangs from the edge, as high as `height`. */
export type BarState = Wingmate & { notch: { width: number; height: number } };
/** `window.bar`, in the bar alone. */
export type BarApi = {
  state(): Promise<BarState | null>;
  /** null: it folds up. */
  onState(cb: (state: BarState | null) => void): void;
  /** How loud it is, 0 to 1, many times a second while it listens. Gives what ends it. */
  onLevel(cb: (level: number) => void): () => void;
  /** Ends what is said or done, and closes the bar. */
  stop(): Promise<void>;
  /** macOS asks, or its settings open. */
  allow(what: NonNullable<Wingmate["what"]>): Promise<void>;
  /** In a lesson: to the step after or before this one. */
  move(to: "next" | "back"): Promise<void>;
  answer(yes: boolean): Promise<void>;
  /** How large its shape is, in pixels: beside it the pointer is not for the bar. */
  size(width: number, height: number): Promise<void>;
};

/** "needs": only what waits for the person, and cards given to them. */
export type NotificationMode = "all" | "needs" | "off";

export type State = {
  /** Kept for this Mac. `blocked`: macOS did not let the last one be shown. */
  notifications?: { mode: NotificationMode; blocked?: true };
  /** The voices that can read messages out loud, the usual one first, and whether they were fetched to this Mac. Missing: there is none, and nothing offers it. */
  speech?: { voices: Voice[]; kept: boolean };
  /** What this Mac is called, as in System Settings. Missing: not known. */
  mac?: string;
  /** Of both homes: this Mac's first, then the cloud's, each in the order they were made. */
  mates: Mate[];
  /** Of both, the oldest first. */
  needs: Need[];
  /** null: still checking. */
  agents: Record<Agent, AgentStatus> | null;
  /** What a mate on this Mac can run on. */
  agentModels: Record<Agent, AgentModels>;
  /** `account` is null while nobody is known on this Mac, and stays once signed out ("ended"); `models` is empty until they are known. */
  cloud: { link: Link; account: Account | null; models: Model[]; server?: CloudServer };
  /** Newest first: this Mac's and the cloud's in one list, an app that is on both once. null: there are no Apps here at all. Signed out, those on this Mac stay as they are. */
  apps: AppRow[] | null;
  /** In the server's order. null: there are no projects here, signed out or because the server does not have them. */
  projects: Project[] | null;
  /** The kinds of agent outside Casuro the person has connected. null: none can be, signed out or because the server does not know them. */
  outside: OutsideKind[] | null;
  /** What Wingmate runs on: a plan on this Mac, or Mates Cloud, whose `models` for it these are. Missing: it is not offered here. */
  wingmate?: { on: Agent | "casuro"; model: string; /** It goes ahead without asking yes or no. */ autopilot: boolean; text: WingmateText; models: Pick<Model, "id" | "name">[] };
  /** Missing: this copy cannot update itself, as from source (electron/updates.cjs). */
  update?: Update;
};

/** Something that was done, for Activity. Its mate or app says who. */
export type ActivityRow = {
  id: string;
  at: number;
  mateId?: string;
  appId?: string;
  /** "done": a turn ended. "routine": one a routine began. "error": either, when it failed. */
  kind: "done" | "routine" | "call" | "error" | "app";
  /** What it was about, in one line: what was asked, the routine's name, who was on the phone. */
  title: string;
  /** How it ended, in one line: the last the mate said, or what went wrong. */
  text?: string;
};

export type ActivityApi = {
  /** Newest first, of both homes. `cursor`: where the last page ended; null: that was the beginning. */
  get(cursor?: string): Promise<{ rows: ActivityRow[]; cursor: string | null }>;
  /** Something was added or taken away: ask for the first page again. */
  onActivity(cb: () => void): Off;
};

// ---- Apps: small web apps built on this Mac or in Mates Cloud, which runs what is published (electron/local-apps, apps/web/convex/microApps).

/** What a mate or an app's builder runs on: a model of Mates Cloud, or a tool on this Mac. No `model`: the tool's own default. */
export type Runs = { on: "cloud" | Agent; model?: string; effort?: string; fast?: boolean };

export type AppRow = {
  id: string;
  /** Its id in Mates Cloud, where that may be another one. */
  cloud?: string;
  name: string;
  /** Names the picture of its first page; the picture itself is `apps.cover(id)`, asked for again when this changes. null: none yet, and its first letter is drawn. */
  cover: string | null;
  /**
   * "building": the builder is at work, or a version is on its way out. "waiting": it asked something and is not at work.
   * "ready": not published. "live", "paused": for the people it is for. "failed": it could not be set up, or the builder's last turn
   * or the last publishing failed; a live one stays live to its people, and `url` says so.
   */
  status: "building" | "waiting" | "ready" | "live" | "paused" | "failed";
  /** What the builder is doing now, as beside a mate's name. */
  doing: string | null;
  /** When the builder's running turn began. */
  since: number | null;
  /** Where it is live, or null. */
  url: string | null;
  unread: boolean;
  updatedAt: number;
  /** This person may work on it: its maker, or an admin. Anyone else can only open it at `url`; the calls below are refused. */
  mine: boolean;
  /** Where it may be built, and where it is now. One on this Mac is worked on signed out too. */
  host: Host;
  where: Home;
  /** It is to move there: after its builder's turn, or once the tools are there. */
  going?: Home;
};

/** The tools for building apps on this Mac, downloaded once. `done` and `total` in bytes. "failed": `apps.getKit` tries again. */
export type AppKit = { is: "none" } | { is: "downloading"; done: number; total: number } | { is: "failed"; why: string };

// ---- Projects and their boards, on Mates Cloud. The shapes are the web app's own (projects/board.ts).

export type { BoardPeople, Project, Who };
/** `url`: a channel, which is only on the web. */
export type Card = Omit<ServedCard, "work"> & { work?: Omit<CardWork, "chat"> & { chat?: CardWork["chat"] & { url?: string } } };

/** A person's picture (`Who.imageUrl`) comes as a data address, and a mate in `work.chat` by the id it has in `State.mates`. */
export type ProjectsApi = {
  create(project: { name: string; visibility?: BoardVisibility }): Promise<string>;
  rename(id: string, name: string): Promise<void>;
  /** Takes it out of the list, with its cards kept. */
  archive(id: string): Promise<void>;
  /** Whom this person may give a card to. */
  people(): Promise<BoardPeople & { /** The mates and agents of theirs: only an owner may start one. */ own: string[] }>;
  /** Its cards, followed from then on through `onBoard` until `leave`. */
  board(id: string): Promise<Card[]>;
  leave(id: string): Promise<void>;
  onBoard(cb: (id: string, cards: Card[]) => void): Off;
  addCard(card: { projectId: string; title: string; notes?: string; column?: Card["column"]; assignee?: AssigneeInput }): Promise<string>;
  /** `projectId` moves it to another project. `assignee` null: nobody does it. */
  changeCard(id: string, patch: { title?: string; notes?: string; assignee?: AssigneeInput | null; projectId?: string }): Promise<void>;
  /** Between two cards of a lane. STARTS a mate or an agent when its card is put in progress. */
  moveCard(id: string, to: { column: Card["column"]; beforeId?: string; afterId?: string }): Promise<void>;
  /** Hands it to the mate or agent it is given to. */
  startCard(id: string): Promise<void>;
  /** Only its maker or an admin may. */
  removeCard(id: string): Promise<void>;
};

/** What the builder asks while it works. It does not wait: it goes on with its own pick, and an answer steers it. */
export type AppAsk = { id: string; questions: { question: string; options: { label: string; hint?: string; /** A palette, as CSS hex colours. */ colors?: string[] }[] }[] };

/** One app, as its tab shows it. The rest of it is its row in `State.apps`. */
export type AppView = {
  /** Who builds it: Casuro's builder, or the mate its maker picked. */
  builder: { name: string; face: string; avatar?: MateAvatar | null; voice?: string };
  /** Why it could not be set up, in one sentence; `retry` tries again. Until then nothing can be built. */
  problem: string | null;
  ask: AppAsk | null;
  /**
   * Its working copy. "building": there is no page to show yet, and it comes by itself. "waking": its computer is starting.
   * "failed": it did not start; `preview.reload` tries again.
   * "stopped": the person stopped the one on this Mac. `preview.start` or the builder's next turn starts it.
   */
  preview: "building" | "waking" | "ready" | "failed" | "stopped";
  /** Where the working copy is, for its bar ("https://guest-list--preview.mates-apps.example"). Only this app's own view can open it. */
  previewUrl: string | null;
  /** There is something newer than what is live, and nothing on its way. */
  canPublish: boolean;
  /** The number of the live version. null: publishing it is the first time. */
  version: number | null;
  /** The version on its way out, or null. */
  publishing: { version: number; step: "building" | "migrating" | "starting" } | null;
  /** Why the last publishing failed, in one sentence. */
  publishError: string | null;
  /** Publishing would change what the live app keeps: how it keeps it from then on, as the builder wrote it (Markdown), for the person to agree to first. */
  newData: string | null;
  /** What its builder runs on. null: not known, and nothing is offered. */
  runs: Runs | null;
  /** It waits for the tools on this Mac, and goes on by itself once they are there. null: it does not. */
  kit: AppKit | null;
  /** Its folder on this Mac, or null. */
  folder: string | null;
};

// Its settings window. What it shows of an app: electron/cloud/app-manage.cjs, and for one on this Mac electron/local-apps. Signed out it has its name and its versions; the rest is empty.

/** `commit`: the whole one. `number`: it was published as this version. */
export type AppVersion = { commit: string; title: string; at: number; number: number | null; live: boolean; canRestore: boolean };
export type GithubAccount = { id: number; login: string; organization: boolean; picture: string | null };
/** `text`: what to show for every state but "copied", in one sentence. `commit`: seven letters. Only a "failed" one is tried again. */
export type AppRepo = { name: string; url: string; state: "copying" | "copied" | "failed" | "stopped" | "empty"; text: string | null; commit: string | null; at: number | null };
/** A name, and whether it has a value in each space. The values never come here. */
export type AppSecret = { name: string; purpose: string | null; host: string | null; needed: boolean; preview: boolean; live: boolean };
export type AppRole = "admin" | "member";
/** `joined`: they have opened it. */
export type AppPerson = { id: string; email: string; role: AppRole; joined: boolean };
export type AppSettings = {
  name: string;
  /** "guest-list.mates-apps.example" */
  address: string | null;
  /** "draft": never published, so there is nothing to pause. */
  running: "draft" | "live" | "paused";
  /** `note`: how the check of a public one stands. */
  who: { is: "private" | "public"; canBePublic: boolean; note: string | null; reasons: string[] };
  /** Newest first. */
  versions: AppVersion[];
  moreVersions: boolean;
  /** null: the server has no GitHub. `accounts`: only at "pick". `changes`: the last ones; `url` once it is on GitHub. */
  github: null | { step: "idle" | "signing-in" | "connecting" | "pick"; accounts: GithubAccount[]; repo: AppRepo | null; changes: { commit: string; title: string; at: number; url: string | null }[] };
  secrets: AppSecret[];
  people: AppPerson[];
};

/** The name, pausing, the host and deleting are in `AppsApi`. */
export type AppSettingsApi = {
  /** Reads it and follows it through `onChange` until `close`, which also gives up a sign-in to GitHub under way. */
  open(id: string): Promise<AppSettings>;
  close(id: string): Promise<void>;
  onChange(cb: (id: string, value: AppSettings | { error: string }) => void): Off;
  /** true: there are more still. */
  olderVersions(id: string): Promise<boolean>;
  /** That version's code, saved as a new version on top. Its data stays. */
  restore(id: string, commit: string): Promise<void>;
  /** Opens the person's browser if it must. Done when it is connected, given up, or an account is to be picked. */
  connectGithub(id: string): Promise<void>;
  pickGithub(id: string, accountId: number): Promise<void>;
  /** Gives up the sign-in or the pick. */
  cancelGithub(id: string): Promise<void>;
  retryGithub(id: string): Promise<void>;
  /** Stops copying. Nothing on GitHub changes. */
  disconnectGithub(id: string): Promise<void>;
  /** Only the values given are written. `add`: refused when the name is there already. */
  saveSecret(id: string, secret: { name: string; preview?: string; live?: string; add?: true }): Promise<{ name: string }>;
  removeSecret(id: string, secret: { name: string; space: "preview" | "live" }): Promise<void>;
  setWho(id: string, to: "private" | "public"): Promise<void>;
  addPerson(id: string, person: { email: string; role: AppRole }): Promise<void>;
  setPersonRole(id: string, personId: string, role: AppRole): Promise<void>;
  removePerson(id: string, personId: string): Promise<void>;
};

/** Its builder's chat is a chat like a mate's: `Item`s, which arrive through `Api.onItem` and `onCleared` with the app's id. A message sent while it works reaches it at its next step; only one sent while its tools are missing, or while it moves, is `queued`. */
export type AppsApi = {
  /** STARTS THE BUILDER on what the person wrote, and answers with the app's id. It is in `State.apps` soon after. In the cloud only an admin may; the refusal says so. On this Mac without its tools it waits (`AppView.kit`). */
  create(app: { prompt: string; host: Host; runs: Runs }): Promise<string>;
  /** Another host moves its work there. */
  setHost(id: string, host: Host): Promise<void>;
  setRuns(id: string, runs: Runs): Promise<void>;
  /** The picture `AppRow.cover` names, as a data address. */
  cover(id: string): Promise<string | null>;
  /** Opens it and follows it: news comes through onApp. */
  get(id: string): Promise<AppView>;
  onApp(cb: (id: string, app: AppView) => void): Off;
  chat(id: string): Promise<Item[]>;
  /** As `Api.older`. */
  older(id: string): Promise<boolean>;
  /** `replyTo` as in `Api.send`. */
  send(id: string, text: string, more?: { replyTo?: string }): Promise<void>;
  /** The builder's turn. */
  stop(id: string): Promise<void>;
  seen(id: string): Promise<void>;
  /** The label picked for each question, by its place; one left out was not answered. null: none of them, and the card goes. The answer appears in the chat as the person's message. */
  answer(id: string, askId: string, picks: Record<number, string> | null): Promise<void>;
  /** Puts the working copy live, for everyone who may open it. `newData`: the person has agreed to `AppView.newData`; without it such an update is refused. */
  publish(id: string, agreed?: { newData: true }): Promise<void>;
  /** Sets it up again after `AppView.problem`. */
  retry(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  /** Taken off the web for a while. Only a live one. */
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  /** FOR GOOD, with its data. Ask first. */
  remove(id: string): Promise<void>;
  /** Its page on the web. */
  openWeb(id: string): Promise<void>;
  /** In Finder. */
  openFolder(id: string): Promise<void>;
  /** Downloads the tools for building on this Mac. How it goes comes in the `kit` of every app that waits for them. */
  getKit(): Promise<void>;
  /** Its working copy (or, under `<id>:live`, what is live) in a view over the window, as a mate's browser is. Its computer is kept awake while it is shown. */
  preview: {
    show(id: string, rect: Rect | null): Promise<void>;
    reload(id: string): Promise<void>;
    /** "back", "forward", or a page of this app ("/orders"). */
    go(id: string, where: string): Promise<void>;
    /** A picture of it as it stands, for its place while something lies over it. null: there is none. */
    still(id: string): Promise<string | null>;
    /** Of the working copy on this Mac. */
    stop(id: string): Promise<void>;
    start(id: string): Promise<void>;
    /** What it uses now: bytes, and percent of one core. null: it does not run. Asked only while somebody looks. */
    usage(id: string): Promise<{ memory: number; cpu: number } | null>;
    onPage(cb: (id: string, page: Page) => void): Off;
  };
};

export type Template = { id: string; name: string; job: string; face: string; starters: string[] };

export type Rect = { x: number; y: number; width: number; height: number };

export type Page = { url: string; title: string; loading: boolean; canBack: boolean; canForward: boolean };

// ---- A mate's phone. The names and the words of a refusal are the web app's (apps/web/convex/mates/phone.ts, phoneActions.ts, phoneRequests.ts).

/** Numbers are E.164 ("+14155550123"), money is in cents, times are in ms. */
export type PhoneLine = {
  phoneNumber: string;
  /** "active" answers; "provisioning" is being set up; anything else is switched off and answers until `releaseAt`. */
  status: "active" | "provisioning" | "releasing";
  releaseAt: number | null;
  /** The owner's own phone, once verified. */
  ownerCallerNumber: string | null;
  /** A code was given and still counts. */
  verifying: boolean;
  hasPin: boolean;
  pinLockedUntil: number | null;
};

export type Phone = {
  /** Why there can be no number here at all, in words ("Phone numbers are not available here."), or null. */
  unavailable: string | null;
  line: PhoneLine | null;
  /** What a number costs on this plan, and a minute of talk. */
  price: { cents: number; interval: "monthly" | "yearly"; creditsPerMinute: number };
  /** Why this plan cannot have a number, or null. `upgradeUrl`: where this person can change that; null when only an admin can. */
  ineligible: string | null;
  upgradeUrl: string | null;
  /** The last number asked of an admin, while it waits or once it is declined. */
  request: { id: string; status: "pending" | "declined"; phoneNumber: string; declineReason: string | null } | null;
};

export type PhoneCheck =
  | { status: "ineligible"; reason: string }
  | { status: "no-card"; canAddCard: boolean }
  | {
      status: "ready";
      /** "Visa 4242", or null where the plan is invoiced. */
      card: string | null;
      needsApproval: boolean;
      interval: "monthly" | "yearly";
      priceCents: number;
      todayCents: number | null;
      alsoDueCents: number | null;
      renewsAt: number | null;
    };

export type PhoneCall = {
  id: string;
  direction: "inbound" | "outbound";
  role: "owner" | "guest";
  /** The other end, or "anonymous" when withheld. */
  otherParty: string;
  startedAt: number;
  /** Missing while it is on the line. */
  endedAt?: number;
  seconds?: number;
  /** "answered", "message", "verified", "missed", "refused", "dropped", "failed", "busy", "voicemail", "unclear". */
  outcome?: string;
  summary?: string;
  /** Whether the mate has been told of it. */
  reportState?: "pending" | "sent" | "failed";
  reportAttempts?: number;
  /** 0: there is nothing to read. */
  transcriptLines: number;
};

/** A mate's screen on the server. `view` changes when it is another screen than before: the one being drawn is over. */
export type Screen = { state: "asleep" | "starting" | "ready"; view: number };

export type ScreenApi = {
  get(mateId: string): Promise<Screen>;
  onScreen(cb: (mateId: string, screen: Screen) => void): Off;
  /** Opens the screen, and ends the one that was open. Resolves with a number for the line. What comes over it is VNC that asks for no password. */
  connect(mateId: string): Promise<number>;
  write(connection: number, bytes: Uint8Array): Promise<void>;
  close(connection: number): Promise<void>;
  /** Null: the line is over. May come before `connect` has resolved. */
  onData(cb: (connection: number, bytes: Uint8Array | null) => void): Off;
};

export type PhoneApi = {
  get(mateId: string): Promise<Phone>;
  onPhone(cb: (mateId: string, phone: Phone) => void): Off;
  /** The last 20, newest first. */
  calls(mateId: string): Promise<PhoneCall[]>;
  onCalls(cb: (mateId: string, calls: PhoneCall[]) => void): Off;
  /** What was said in one call. */
  said(mateId: string, callId: string): Promise<{ speaker: "caller" | "mate"; text: string }[]>;

  /** Asks now whether the card can be charged, and what it would cost today. Charges nothing. */
  check(mateId: string): Promise<PhoneCheck>;
  /** Opens the card page in the person's own browser and returns; the window checks again when it is back in front. */
  addCard(mateId: string): Promise<void>;
  /** False: an admin was already asked today. */
  askAdminForCard(mateId: string): Promise<{ sent: boolean }>;
  search(mateId: string, areaCode: string): Promise<{ phoneNumber: string; locality: string | null; region: string | null; nearby: boolean }[]>;
  /** CHARGES THE CARD, unless an admin has to approve. Called only from the button that says the price. */
  buy(mateId: string, order: { phoneNumber: string; areaCode: string }): Promise<{ status: "pending" } | { status: "bought"; phoneNumber: string; /** Another one, since the first was just taken. */ substituted: boolean }>;
  cancelRequest(mateId: string, requestId: string): Promise<void>;

  switchOff(mateId: string): Promise<{ releaseAt: number }>;
  /** The code to key in on a call from the owner's own phone. */
  verify(mateId: string): Promise<{ code: string; expiresAt: number }>;
  forgetPhone(mateId: string): Promise<void>;
  /** Four digits. */
  setPin(mateId: string, pin: string): Promise<void>;
  clearPin(mateId: string): Promise<void>;
};

/** One limit of a plan. `label` is how long it runs for, as it is shown: "5h", "Weekly", "Weekly Opus". */
export type UsageWindow = { label: string; /** 0-100 */ used: number; /** ms */ resetsAt?: number };

/** What a plan has used up, in the plan's own numbers. One that is not known is missing, never 0. */
export type PlanUsage = {
  id: "claude" | "codex" | "grok" | "dots" | "muse" | "cloud";
  name: string;
  /** The plan, in words: "Max". */
  plan?: string;
  windows: UsageWindow[];
  /** Which of `windows` speaks for the plan: the one closest to its limit. */
  main?: number;
  /** When these numbers were read, in ms. They stay when a later reading fails, with `error` beside them. */
  at?: number;
  /** Why the last reading failed, in one plain sentence. */
  error?: string;
  /** Only Grok: its program on this Mac cannot say what is used until the person does this. There are no numbers then. */
  setup?: "install" | "signIn" | "update";
  /** Of an agent outside Casuro that says no percentage: how many tasks it was sent this week, from Monday on. Only where it is connected. */
  tasks?: number;
  /** Only Mates Cloud, in credits. */
  credits?: { left: number; of?: number; resetsAt?: number };
  /** Where the person can see or change it on the web. */
  url?: string;
};

/** Every plan the person has, whatever is on screen: Claude and ChatGPT where installed and signed in, Mates Cloud where signed in,
 * and the agents outside Casuro. Grok is always there: with numbers, or with `setup`. */
export type UsageApi = {
  /** As last read, at once. A row not read yet has no windows, no `at` and no error. News comes through onUsage. */
  get(): Promise<PlanUsage[]>;
  /** Reads anew and answers with that. */
  refresh(): Promise<PlanUsage[]>;
  /** Every row, each time. */
  onUsage(cb: (usage: PlanUsage[]) => void): Off;
};

// ---- Settings of Mates Cloud: the web app's pages (apps/web/src/lib/settings-pages.ts), of the open organization.
// Credits are numbers, written as the web writes them (formatCredits). Times are in ms, prices of models in dollars per 1M tokens.
// Every picture is a data address, or null: until it has been read, and when there is none.

export type SettingsPageId = "usage" | "models" | "skills" | "outside-agents" | "organization" | "members" | "mates" | "org-usage" | "billing" | "api-keys";

export type Person = { userId: string; name: string; picture: string | null };
/** A mate where it is one row among others. One that was deleted has no face. */
export type MateRow = { mateId: string; name: string; face: string | null; avatar?: MateAvatar | null; deleted: boolean };

/** Settings > Usage: the person's own. The calls themselves are read with `calls`. */
export type MyUsageSettings = {
  /** This billing period; null when there is nothing to show. `of` null: no cap, and `percent` means nothing. */
  used: { credits: number; of: number | null; percent: number; period: { start: number; end: number } | null } | null;
  /** What Casuro Auto saved, in dollars, all time. */
  saved: AutoSaved | null;
  /** 90 days, the oldest first, quiet ones too. `at`: midnight UTC. */
  days: { at: number; credits: number }[];
  /** For the filter of the calls. */
  kinds: string[];
};
export type AutoSaved = {
  usd: number; percent: number; actualUsd: number;
  /** 0: Auto has not been used yet. */
  calls: number;
  /** `logo`: a file in apps/web/public/agents without its ending ("grok-bot"), or null: use the vendor's mark. */
  agents: { name: string; logo: string | null; vendor: string; model: string; basis: string; priceIn: number; priceOut: number; wouldCostUsd: number | null; savedUsd: number | null }[];
};

export type UsageCall = {
  id: string; at: number;
  /** Null: the organization's own. */
  person: { name: string; picture: string | null } | null;
  /** "What", what it was about ("Mate", "Mia"), and its kind. */
  site: string; subjectKind: string | null; subject: string | null; kind: string;
  model: string; vendor: string;
  /** Null: `state` says why. */
  credits: number | null; state: "done" | "settling" | "failed" | "none";
};
/** The filters are of kinds and people as the page listed them; empty or missing is everyone and everything. `cursor`: what the page before gave. */
export type UsageCallsAsk = { mine: boolean; days: 7 | 30 | 90; kinds?: string[]; people?: string[]; cursor?: string };

export type ModelsSettings = {
  /** Whether this person may switch and choose. */
  canChange: boolean;
  /** The strongest first; the unmeasured after them by name. */
  models: ModelRow[];
  /** "Model for each kind of work". */
  work: ModelWork[];
};
export type ModelRow = {
  id: string; name: string; provider: string; tier: string | null; about: string | null; on: boolean;
  /** How many tasks run on it; above 0 is "In use". */
  uses: number;
  /** "text", "image", "file", "audio". */
  input: string[]; output: string[];
  context: number | null; maxOutput: number | null; priceIn: number; priceOut: number; priceCacheRead: number | null;
  /** Output tokens a second, and the indexes of artificialanalysis.ai; null: not rated. */
  speed: number | null; intelligence: number | null; coding: number | null; math: number | null;
  /** Seconds. */
  firstToken: number | null;
  costPerTaskUsd: number | null; tools: boolean; reasoning: boolean; structured: boolean;
};
export type ModelChoice = { id: string; name: string; provider: string; priceIn: number; priceOut: number };
/** `model`: chosen for all its tasks, or null: each on its own. */
export type ModelWork = {
  key: string; name: string; model: ModelChoice | null; choices: ModelChoice[];
  /** `model`: chosen here, or null; `runsOn`: what it runs on either way. `fixed`: nobody can choose. `ignored`: why the choice does not count. */
  tasks: { key: string; name: string; about: string; model: string | null; runsOn: ModelChoice; choices: ModelChoice[]; fixed: boolean; ignored: string | null }[];
};

export type SkillsSettings = { canChange: boolean; skills: Skill[] };
/** `own`: the organization's, which its admins may write; the others are Casuro's. */
export type Skill = { ref: string; own: boolean; title: string; description: string; instructions: string; on: boolean; updatedAt: number | null };
export type SkillDraft = { title: string; description: string; instructions: string };

/** `canDelete`: only an owner may. */
export type OrganizationSettings = { id: string; name: string; slug: string; picture: string | null; canDelete: boolean };

export type MembersSettings = { people: Member[] };
/** Any role a person holds is read ("owner", an old "hiring_manager"); only these are given. */
export type GivenRole = "admin" | "member";
export type Member = Person & {
  email: string; role: string;
  /** "active", "invited", "disabled", and whatever older ones there are. */
  status: string;
  joinedAt: number | null;
  /** Nobody changes, switches off or removes themselves. */
  isYou: boolean;
  /** Only while they are invited. */
  invite: { id: string; expired: boolean; email: "sending" | "sent" | "failed"; error: string | null } | null;
};

/** What a mate shares, from least to most. */
export type SharingLevel = "none" | "free_busy" | "summary" | "full" | "ask_owner";
export type SharingAudience = "owner" | "org_member";
export type MatesSettings = {
  /** Mates can be found by their owner only. */
  ownerOnly: boolean;
  /** One row for each kind of data; `limit` null is "No limit". `name` is the plain one ("Google Calendar"); `levels` are the ones to offer. */
  limits: { scope: string; name: string; cells: Record<SharingAudience, { limit: SharingLevel | null; levels: { id: SharingLevel; name: string }[] }> }[];
  /** For the filter of the log. */
  mates: { mateId: string; name: string; owner: string }[];
  requests: {
    open: number; answered: number; unanswered: number; medianMinutes: number | null;
    /** The open ones first. `state` is in words ("waiting on its owner"), and `late` says it is past due. */
    list: { id: string; asker: string; person: string; mate: string; question: string; state: string; late: boolean; at: number }[];
    undelivered: { id: string; mate: string; type: string; tries: number; error: string; at: number }[];
  };
};
export type ChannelType = "public" | "private" | "direct";
/** `openedBy` and `paidBy` are as they are read ("Mia (Ada Lee's mate)"). `more`: there are more members than `members`. */
export type ChannelRow = { id: string; name: string; type: ChannelType; purpose: string | null; openedBy: string; paidBy: string; members: number; more: boolean; mates: number; events: number; createdAt: number };
export type LogKind = "share" | "approval" | "refusal" | "report" | "membership" | "lookup" | "policy" | "message";
/** `said`: the whole sentence. `where`: the channel's name, or "Outside channels" without an id. */
export type LogRow = { id: string; at: number; kind: LogKind | null; kindName: string; said: string; text: string | null; where: string; channelId: string | null };
/** A page of a long list. `cursor` null: that was the last. A page may be short, or empty, and still not be the last. */
export type Paged<T> = { rows: T[]; cursor: string | null };

/** Settings > Org usage. What was spent in 7, 30 or 90 days is read with `spent`, the calls with `calls`. */
export type OrgUsageSettings = {
  /** This billing period; null on a server without allowances. `left` null: no cap. `canSpend` false: `why` says what stops them. */
  wallets: (Person & { isYou: boolean; used: number; left: number | null; percentLeft: number | null; overage: number; canSpend: boolean; why: string | null })[] | null;
  /** For the filters of the calls. */
  kinds: string[]; people: { userId: string; name: string }[];
};
export type Spent = {
  total: number;
  kinds: { kind: string; credits: number }[];
  /** The most first. `own` without their mates, `total` with them; `mates`: how many they have. */
  people: (Person & { own: number; total: number; mates: number })[];
  mates: (MateRow & { owner: string | null; credits: number })[];
  /** There were more calls than are summed: only those since this time are. Null: all of them. */
  since: number | null;
};

/** Settings > Billing. Whatever is paid is done on the web: `openWeb("billing")`. */
export type BillingSettings = {
  plan: { name: string; active: boolean; /** Why it is not. */ why: string | null; trialDaysLeft: number | null; renewsAt: number | null; interval: "monthly" | "yearly" | "trial" | null; hasCustomer: boolean };
  /** `of` and `left` null: no cap. */
  credits: { used: number; of: number | null; left: number | null; percent: number; overage: number; overageUsd: number };
  /** Null: this plan has none to set. `limitCents` null: no limit is set. */
  overage: { limitCents: number | null; spentCents: number } | null;
  phone: {
    priceCents: number;
    /** "auto": members get a number without asking, and the card is charged at once. */
    approval: "auto" | "admin";
    waiting: { id: string; mate: string; by: string; phoneNumber: string; at: number }[];
    lines: { id: string; mate: string; owner: string; phoneNumber: string; status: "active" | "releasing"; releaseAt: number | null }[];
  };
};
/** `url` and `pdf` are for `openLink`. */
export type Invoice = { id: string; number: string | null; at: number; cents: number; currency: string; status: string; url: string | null; pdf: string | null };

/** Settings > Agents: the person's own agents outside Casuro, which their mates may give tasks to. `url`: where one calls Casuro, and `dotsUrl` where Dots does. */
export type AgentsSettings = {
  url: string; dotsUrl: string;
  agents: { id: string; name: string; kind: OutsideKind; on: boolean; /** The person sees a task and says yes before it is sent. */ asks: boolean; seenAt: number | null; /** Only Dots, which signs in first and then watches for tasks. */ watching: boolean; /** How many it was sent this week, from Monday on. null: the server does not say. */ tasks: number | null }[];
};

export type ApiKeysSettings = { keys: { id: string; name: string; start: string; active: boolean; createdAt: number; lastUsedAt: number | null; uses: number }[] };

export type SettingsPages = {
  usage: MyUsageSettings; models: ModelsSettings; skills: SkillsSettings; "outside-agents": AgentsSettings;
  organization: OrganizationSettings; members: MembersSettings; mates: MatesSettings; "org-usage": OrgUsageSettings; billing: BillingSettings; "api-keys": ApiKeysSettings;
};
/** A page as it is now, or why it can no longer be shown ("Only organization admins can do this."). */
export type SettingsNews = { [P in SettingsPageId]: { page: P; value: SettingsPages[P]; error?: undefined } | { page: P; value?: undefined; error: string } }[SettingsPageId];

/**
 * Only on Mates Cloud. Who may see and do what is the server's to say: anything may be refused, with the words to show.
 * The admin pages are listed only where `Account.admin`. After an action the open page comes anew by itself.
 */
export type SettingsApi = {
  /** Opens a page and follows it until it is closed, another one is opened, or the organization changes: then ask again. */
  get<P extends SettingsPageId>(page: P): Promise<SettingsPages[P]>;
  /** The page is no longer looked at. Nothing happens when another one is open by now. */
  close(page: SettingsPageId): Promise<void>;
  onSettings(cb: (news: SettingsNews) => void): Off;
  /** The same page of the web app, in the person's browser. */
  openWeb(page: SettingsPageId): Promise<void>;

  // Usage and Org usage. Read once, not followed.
  calls(ask: UsageCallsAsk): Promise<Paged<UsageCall>>;
  spent(days: 7 | 30 | 90): Promise<Spent>;
  /** A whole number, for this billing period. */
  moveCredits(move: { from: string; to: string; credits: number }): Promise<void>;

  // Models
  setModel(modelId: string, on: boolean): Promise<void>;
  /** `key`: of the work or of one task. Null: back to the default. */
  chooseModel(key: string, modelId: string | null): Promise<void>;

  // Skills
  setSkill(ref: string, on: boolean): Promise<void>;
  /** Without `ref` it is a new one. */
  saveSkill(skill: SkillDraft & { ref?: string }): Promise<void>;
  archiveSkill(ref: string): Promise<void>;

  /** Settings > Agents. The name is the kind's own, with a number where that is taken. The address and the key are Grok Bot's webhook, for no other kind. `code` is told this once; Dots has none. */
  connectAgent(agent: { kind: OutsideKind; webhookUrl?: string; webhookKey?: string }): Promise<{ id: string; code: string | null }>;
  setAgent(id: string, to: { on?: boolean; asks?: boolean }): Promise<void>;
  /** The old code stops at once. `seenBefore`: when the agent last called with it. */
  newAgentCode(id: string): Promise<{ code: string; seenBefore: number | null }>;
  /** Its tasks go with it. */
  removeAgent(id: string): Promise<void>;
  /** The SKILL.md of a skill, and what one says. */
  skillFile(skill: SkillDraft): Promise<string>;
  readSkillFile(text: string): Promise<SkillDraft>;

  // Organization
  renameOrganization(name: string): Promise<void>;
  /** Lets the person choose a picture. False: they chose none. */
  chooseLogo(): Promise<boolean>;
  /** FOR GOOD, with everything in it. Ask first. `id`: the one that was shown. */
  deleteOrganization(id: string): Promise<void>;

  // Members
  /** SENDS THE EMAILS. `emails` as typed, any number of them. */
  invite(people: { emails: string; role: GivenRole }): Promise<{ sent: string[]; failed: { email: string; why: string }[] }>;
  /** The address to pass on; only the invited person can use it. */
  inviteLink(inviteId: string): Promise<string>;
  resendInvite(inviteId: string): Promise<void>;
  setRole(userId: string, role: GivenRole): Promise<void>;
  setDisabled(userId: string, disabled: boolean): Promise<void>;
  /** Ask first. */
  removeMember(userId: string): Promise<void>;

  // Mates. The lists are read a page at a time, 10 rows each.
  setOwnerOnly(on: boolean): Promise<void>;
  setLimit(limit: { scope: string; audience: SharingAudience; level: SharingLevel | null }): Promise<void>;
  channels(ask: { type?: ChannelType; cursor?: string }): Promise<Paged<ChannelRow>>;
  log(ask: { mateId?: string; channelId?: string; kinds?: LogKind[]; cursor?: string }): Promise<Paged<LogRow>>;

  // Billing
  /** Asked of Stripe, so apart from the page: newest first, the last 20. */
  invoices(): Promise<Invoice[]>;
  /** By the month. Null: no limit. */
  setOverageLimit(cents: number | null): Promise<void>;
  setPhoneApproval(approval: "auto" | "admin"): Promise<void>;
  declinePhone(requestId: string, reason?: string): Promise<void>;
  /** Ask first. */
  switchOffPhone(lineId: string): Promise<{ releaseAt: number }>;

  // API keys
  /** `key` is told this once and kept nowhere: hold it only while it is on screen. */
  createKey(name: string): Promise<{ id: string; name: string; key: string }>;
  /** Ask first, both. */
  deactivateKey(id: string): Promise<void>;
  deleteKey(id: string): Promise<void>;
};

type Off = () => void;

export type Login = { site: string; username: string };

export type Api = {
  state(): Promise<State>;
  onState(cb: (state: State) => void): Off;

  chat(id: string): Promise<Item[]>;
  /** Reads what was said before the first item, which arrives through onItem. False: that was the beginning. */
  older?(id: string): Promise<boolean>;
  /** Add the item, or replace the one with the same id. Items are in order of `at`, which moves when a queued one has its turn. */
  onItem(cb: (mateId: string, item: Item) => void): Off;
  onCleared(cb: (mateId: string) => void): Off;
  /** A notification was clicked: show this mate, this app, or this card. Its row is in the state by then. */
  /** Shares a mate by link. `copy` shares exactly this text and puts the link on the clipboard. */ mateShare: { get(mateId: string): Promise<MateCopy>; copy(mateId: string, text: string): Promise<void>; /** Keeps this text as the copy to share, for the mate to go on from. */ prepare(mateId: string, text: string): Promise<void>; stop(mateId: string): Promise<void> };
  onOpen(cb: (to: string | { projectId: string; cardId: string } | { /** Of a lesson somebody shared, to be looked at first. */ lessonLink: string } | { lessonId: string } | { /** What was to be opened is not there, in words. */ trouble: string }) => void): Off;
  /** The mates whose chats are on the screen now, all of them each time. */
  inView(ids: string[]): Promise<void>;
  setNotifications(mode: NotificationMode): Promise<void>;
  /** The page of System Settings where macOS keeps whether this app may show any. */
  openNotificationSettings(): Promise<void>;

  checkAgents(): Promise<void>;
  /** The next step of `State.update`: looks for one, also again after it failed, or restarts into it, once the mates here are done or at the second call. */
  installUpdate?(): Promise<void>;
  /** The menu wants a page of Settings shown. */
  onSettings?(cb: (page: "general") => void): Off;
  templates(): Promise<Template[]>;

  /** `host`: missing is "dynamic"; `home` must be one it allows. `agent` for one on this Mac. `model`, `effort` and `fast` as in Mate; left out in the cloud, the model is the server's own choice. */
  create(mate: { name: string; job: string; face: string; /** The id of its own avatar. */ avatar?: string | null; voice?: string; template?: string; host?: Host } & ({ home: "mac"; agent: Agent; model?: string; effort?: string; fast?: boolean } | { home: "cloud"; model?: string; effort?: string })): Promise<string>;
  /** A change of model, effort or Fast counts from the next turn, one of approval from the next step. An effort or Fast that a new model does not have falls away. */
  /** `home`, with the model there: the next message goes to that side, which is made when it is sent. For "mac" name the `agent`; a missing `model` is the default there. */
  /** `host`: where it runs now stays, if that is allowed. If not, it goes to the other side as with `home`, so name the `agent` or the model there. Nothing is deleted. */
  update(id: string, patch: Partial<Pick<Mate, "home" | "host" | "name" | "job" | "face" | "voice" | "agent" | "model" | "effort" | "fast" | "approval">> & { /** The id of its own avatar; null takes it away. */ avatar?: string | null }): Promise<void>;
  remove(id: string): Promise<void>;

  /** `replyTo`: the id of the item it answers, one of kind "user" or "mate". */
  send(id: string, text: string, more?: { replyTo?: string }): Promise<void>;
  /** Lets this Mac answer a mate that is `held`, until Mates Cloud is back. */
  standIn(mateId: string): Promise<void>;
  /** There are words in its box, or none any more: where it is answered does not go back to Mates Cloud under them. */
  drafting(mateId: string, has: boolean): Promise<void>;
  /** Opens a live call with a mate, or with an app's builder (null), through Mates Cloud, which the organization open there pays. */
  openCall(mateId: string | null, offer: VoiceOffer): Promise<{ sdp: string }>;
  /** Used only while `State.speech` says there is a voice. */
  speech?: SpeechApi;
  stop(id: string): Promise<void>;
  seen(id: string): Promise<void>;
  clearChat(id: string): Promise<void>;
  /** `{ yes }` is the older form of the same answer and still works. */
  answer(needId: string, reply: { answer: Answer; text?: string } | { yes: boolean; text?: string }): Promise<void>;
  /** What the mate may do without asking, newest last: allowed with "always", or a site its owner named in a message. */
  known(id: string): Promise<Known[]>;
  forget(id: string, item: Known): Promise<void>;

  notes(id: string): Promise<string>;
  saveNotes(id: string, text: string): Promise<void>;
  onNotes(cb: (mateId: string, text: string) => void): Off;

  routines(id: string): Promise<Routine[]>;
  saveRoutine(id: string, routine: { id?: string; name: string; task: string; schedule: Schedule; paused?: boolean }): Promise<void>;
  removeRoutine(id: string, routineId: string): Promise<void>;
  runRoutine(id: string, routineId: string): Promise<void>;
  onRoutines(cb: (mateId: string, list: Routine[]) => void): Off;

  browser: {
    show(mateId: string, rect: Rect | null): Promise<void>;
    go(mateId: string, where: string): Promise<void>;
    /** What it shows now; an empty `url` when nothing is open. */
    page(mateId: string): Promise<Page>;
    onPage(cb: (mateId: string, page: Page) => void): Off;
  };

  /** Saved for all the mates on this Mac, and always this Mac's own, wherever a mate lives. No password ever comes here. */
  logins: {
    list(): Promise<Login[]>;
    /** Signs that site out too. Ask first. */
    remove(site: string): Promise<void>;
    answer(mateId: string, save: boolean): Promise<void>;
    /** The person signed in on a mate's page: ask whether to keep it. null takes the question away. */
    onAsk(cb: (mateId: string, ask: Login | null) => void): Off;
  };

  /** Missing: a mate has one of the characters. */
  avatars?: AvatarsApi;

  usage: UsageApi;
  activity: ActivityApi;
  /** Only where `State.apps` is not null. */
  apps: AppsApi;
  appSettings: AppSettingsApi;
  /** Only where `State.projects` is not null. */
  projects: ProjectsApi;
  /** Only Mates Cloud has it. */
  settings?: SettingsApi;

  /** Only where `can.phone`. */
  phone?: PhoneApi;
  /** Only where `can.computer`. */
  screen?: ScreenApi;

  /** Wingmate. null: it is not offered here. Missing: a window without it. `toggle` opens its bar and listens, or ends all of it as `stop` does. */
  mac?: { state(): Promise<Wingmate | null>; onState(cb: (state: Wingmate | null) => void): Off; toggle(): Promise<void>; stop(): Promise<void>; /** What `State.wingmate` says from then on. No `model`: the first there. */ choose(on: Agent | "casuro", model?: string): Promise<void>; /** Counts from what is said next. */ setAutopilot(on: boolean): Promise<void>; /** One of them or both. Counts from what is said next. */ setText(text: Partial<WingmateText>): Promise<void>;
    /** The lessons on this Mac. What changes them gives all of them. No `id`: a new one. */ lessons: { list(): Promise<Lesson[]>; save(lesson: LessonDraft & { id?: string; /** What it was made from. Should another text be there by now, that one stays too. */ was?: LessonDraft }): Promise<Lesson[]>; remove(id: string): Promise<Lesson[]>; /** One as its file, and a file as one. */ file(lesson: LessonDraft): Promise<string>; read(text: string): Promise<LessonDraft>; /** Opens the bar with it. */ start(id: string): Promise<void>; /** They changed without the window: by a mate, or in the account. Also when others are shared. */ onLessons(cb: (lessons: Lesson[]) => void): Off;
      /** The ids of those that are shared, as last known. */ shared(): Promise<string[]>; /** As it is saved. Its link is then on the clipboard. */ share(id: string): Promise<void>; stopSharing(id: string): Promise<void>; /** One was saved, and the shared one could not follow yet: what to say. */ onUnsent(cb: (why: string) => void): Off;
      /** What a link leads to. Nothing is kept. */ look(link: string): Promise<LessonFound>; /** What was found there, in the Library from now on. */ add(link: string, found: LessonFound): Promise<{ id: string; list: Lesson[] }> } };

  // ---- Mates Cloud, always

  /** Opens the sign-in in the person's own browser. Resolves once signed in; fails with what to tell them. Called again, it starts over. */
  signIn?(): Promise<void>;
  /** What was last seen stays, for viewing only ("ended"). Also stops a sign-in under way. */
  signOut?(only?: "signing-in"): Promise<void>;
  /** Signs in to a server of the person's own, in their browser; null: back to Mates Cloud. "password": an older one, which wants `as`, their email and password there, as well (the password is not kept). Whoever was signed in to the one before is signed out, and nothing of it is shown any more. Fails with what to tell the person, and then nothing has changed; nor has it when it was given up (`signOut("signing-in")`). */
  useServer?(address: string | null, as?: { email: string; password: string }): Promise<"password" | void>;
  openWorkspace?(id: string): Promise<void>;
  /** What deleting the person's Mates Cloud account would take with it, or in `blocked` why it cannot be deleted yet. */
  accountDeletion?(): Promise<AccountDeletion>;
  /** For good. Signed out afterwards, and nothing of it is left on this Mac. */
  deleteAccount?(): Promise<void>;

  textSize: { get(): Promise<TextSize>; set(size: TextSize): Promise<void>; onSize(cb: (size: TextSize) => void): Off };
  /** Whether macOS opens the app at login. null: not offered here. */
  loginStart: { get(): Promise<boolean | null>; set(on: boolean): Promise<void> };
  /** A desktop picture of this Mac's macOS, small, as a data address: the one behind Wingmate in the first steps. null: there is none. */
  wallpaper(): Promise<string | null>;
  /** Asks once more for the organization somebody new is given (`Account.retry`). Fails with why there is none. */
  makeOrganization?(): Promise<void>;
  /** Opens the page of the server where the step is taken (`Account.step`). That it was is heard by itself. */
  takeStep?(): Promise<void>;

  /** When something of the app broke, and "Report a Problem..." of the Help menu (electron/trouble.cjs). */
  trouble?: {
    tell(error: { name: string; message: string; stack?: string }): Promise<void>;
    /** The log, and whether there is a place for issues. */
    get(): Promise<{ log: string; canOpen: boolean }>;
    /** Opens a new issue, filled in, in the person's own browser. */
    open(text: string): Promise<void>;
    /** With the log. False: no place for it was chosen. */
    save(text: string): Promise<boolean>;
    /** The page listens now: a press of the menu that opened the window is told after it. */
    ready(): Promise<void>;
    onReport(cb: () => void): Off;
  };

  openFiles(id: string): Promise<void>;
  openLink(url: string): Promise<void>;
};

declare global {
  interface Window {
    api: Api;
    bar: BarApi;
  }
}

export type TextSize = "small" | "default" | "large" | "larger";
export type AccountDeletion = { blocked: string | null; /** Organizations that go. */ removes: string[]; /** Those others are in, which the person leaves. */ leaves: string[] };
