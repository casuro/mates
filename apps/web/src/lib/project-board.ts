// The shapes of a project's board as the web and the desktop app get them.
// No imports: the desktop keeps a copy, and
// convex/mates/board.ts answers in exactly these types.

export type ProjectColor = "blue" | "green" | "orange" | "yellow" | "cyan" | "dark";

/** The four lanes, in the order they are drawn. */
export const BOARD_COLUMNS = ["todo", "in_progress", "in_review", "done"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

/** Whether the whole organization sees a project, or only the person who made it. */
export type BoardVisibility = "team" | "me";

export type WhoKind = "user" | "mate" | "outside";

export type AgentKind = "grok_bot" | "muse" | "dots" | "dots";

/** What a job an outside agent has not taken yet is called: Muse is not woken, it looks on its own schedule. */
export const sentLabel = (kind: AgentKind | null | undefined): string => (kind === "muse" ? "Waiting for Muse" : "Sent");

/** Who made a card or does it. */
export type Who = {
  kind: WhoKind;
  id: string;
  name: string;
  /** A person's picture. */
  imageUrl?: string;
  /** A mate's character. */
  character?: string;
  /** A mate's own avatar, drawn in place of its character: an address for each state. */
  avatar?: { avatarId: string; standing: string; laptop: string; phone: string } | null;
  /** An outside agent's kind, for its mark. */
  agentKind?: AgentKind;
};

/** Whom a card is given to, as the mutations take it. */
export type AssigneeInput = { kind: WhoKind; id: string };

export type WorkState = "waiting_ok" | "sent" | "working" | "needs_you" | "done" | "failed";

/**
 * Only on a card a mate or an outside agent has been started on. The texts,
 * the chat and the approval are there only for the person whose chat the
 * work runs in; anyone else gets the state and its times.
 */
export type CardWork = {
  state: WorkState;
  startedAt?: number;
  endedAt?: number;
  question?: string;
  reason?: string;
  result?: string;
  chat?: { mateId: string; channelId?: string };
  /** While `waiting_ok`: what to answer with `mates.approvals.decide`. */
  approvalId?: string;
};

export type Card = {
  _id: string;
  projectId: string;
  title: string;
  /** Left out, on a job that began in someone's chat, for everyone else. */
  notes?: string;
  /** Someone other than the person reading, or a mate of theirs, wrote some of it: sending it on always asks. */
  othersWords?: true;
  column: BoardColumn;
  /** Ascending within a lane. */
  rank: number;
  creator: Who;
  assignee?: Who;
  work?: CardWork;
  /** It waits for the person reading: the one thing worth highlighting. */
  needsYou?: true;
  createdAt: number;
  updatedAt: number;
};

export type Project = {
  _id: string;
  name: string;
  color: ProjectColor;
  visibility: BoardVisibility;
  createdBy: Who;
  createdAt: number;
  archivedAt?: number;
  /** The team's project for cards that name none: one per organization, listed first, never archived. */
  isDefault: boolean;
  /** A personal project from before there was a default one: shown last, never renamed or archived. */
  inbox?: boolean;
  counts: Record<BoardColumn, number>;
  /** Cards waiting for this person. */
  needsYou: number;
};

/** `autoSend`: tasks go to this agent of theirs without asking. */
export type BoardPeople = { users: Who[]; mates: Who[]; outside: (Who & { autoSend: boolean })[] };

export const BOARD_LIMITS = { PROJECT_NAME_MAX: 80, TITLE_MAX: 200, NOTES_MAX: 8000 } as const;
