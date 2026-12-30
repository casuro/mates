import type { ChannelType, PrincipalId, PrincipalKind } from "./mateChannels";

// Requests and the router: the pure
// part, with no database and no model. A request's states follow A2A's
// task; `routePost` picks the lane of every message by rule.

export type RequestState = "submitted" | "working" | "input_required" | "completed" | "rejected" | "expired" | "canceled" | "failed";

/** Who an `input_required` request waits on: the target's owner, whoever asked, or a request it opened itself. */
export type WaitingOn = "owner" | "asker" | "child";

export const OPEN_STATES: readonly RequestState[] = ["submitted", "working", "input_required"];

export const isOpen = (state: RequestState): boolean => OPEN_STATES.includes(state);

/**
 * The moves a request may make. Final states have none: a follow-up is a
 * new request. `submitted` may close at once, since the mate's answer can
 * land before the delivery that woke it is marked.
 */
const MOVES: Record<RequestState, readonly RequestState[]> = {
  submitted: ["working", "input_required", "completed", "rejected", "failed", "canceled"],
  working: ["input_required", "completed", "rejected", "failed", "canceled"],
  input_required: ["working", "completed", "rejected", "expired", "failed", "canceled"],
  completed: [],
  rejected: [],
  expired: [],
  canceled: [],
  failed: [],
};

export function canMove(from: RequestState, to: RequestState): boolean {
  return MOVES[from].includes(to);
}

export const REQUEST_LIMITS = {
  /** A request in `submitted` or `working` this long without an outcome has failed. */
  STUCK_MS: 10 * 60 * 1000,
  /** An unanswered question to an owner or an asker is reminded once, then expires. */
  REMIND_MS: 4 * 60 * 60 * 1000,
  EXPIRE_MS: 24 * 60 * 60 * 1000,
  /** Model turns one root request may spend, across every request it led to. */
  TURN_CAP: 8,
  /** How deep requests may nest: a mate asking another to answer what it was asked. */
  MAX_DEPTH: 2,
  /** Requests one principal may open an hour, and one mate may receive. */
  PER_ASKER_PER_HOUR: 30,
  PER_TARGET_PER_HOUR: 30,
  /** Open requests one channel may hold at once. */
  OPEN_PER_CHANNEL: 20,
  QUESTION_MAX: 4000,
  ANSWER_MAX: 4000,
} as const;

/**
 * When a request in `state` next needs looking at: the stuck bound for
 * work, the reminder then the expiry for a question. Null for a final
 * state, which nothing ever looks at again.
 */
export function dueAt(state: RequestState, now: number, reminded: boolean, since: number = now): number | null {
  if (state === "submitted" || state === "working") return now + REQUEST_LIMITS.STUCK_MS;
  if (state === "input_required") return reminded ? since + REQUEST_LIMITS.EXPIRE_MS : now + REQUEST_LIMITS.REMIND_MS;
  return null;
}

/** What a timer does to a request when it fires at its due time. */
export type TimeoutAction = { kind: "fail"; reason: "stuck" } | { kind: "remind" } | { kind: "expire" } | { kind: "none" };

export function onTimeout(state: RequestState, reminded: boolean): TimeoutAction {
  if (state === "submitted" || state === "working") return { kind: "fail", reason: "stuck" };
  if (state === "input_required") return reminded ? { kind: "expire" } : { kind: "remind" };
  return { kind: "none" };
}

// ---- the router ----------------------------------------------------------------

export type RouteMember = {
  principalId: PrincipalId;
  kind: PrincipalKind;
  /** For an agent: the user principal of its owner. */
  ownerId?: PrincipalId;
};

export type OpenRequest = {
  id: string;
  askerId: PrincipalId;
  /** The agent principal that must close it. */
  targetId: PrincipalId;
  /** The user principal of the target's owner. */
  targetOwnerId: PrincipalId;
  state: RequestState;
  waitingOn?: WaitingOn;
  createdAt: number;
};

export type RouteInput = {
  channelType: ChannelType;
  sender: { id: PrincipalId; kind: PrincipalKind };
  mentions: readonly PrincipalId[];
  members: readonly RouteMember[];
  /** The channel's open requests. */
  open: readonly OpenRequest[];
  /** The room service wrote this message to close or report on a request: it starts nothing. */
  closing?: boolean;
};

export type Route =
  | { lane: "request"; kind: "close" }
  | { lane: "request"; kind: "owner_reply"; requestId: string }
  | { lane: "request"; kind: "asker_reply"; requestId: string }
  | { lane: "request"; kind: "new"; targets: PrincipalId[]; notify: PrincipalId[] }
  | { lane: "post"; notify: PrincipalId[] }
  | { lane: "none" };

/**
 * The lane of one message, by its structure alone. First match wins:
 *
 * 1. the room service closing or reporting on a request: that request;
 * 2. the owner a request waits on, mentioning that mate or nobody: their answer;
 * 3. the asker of an open request, mentioning its mate (or nobody while
 *    it waits on them): their reply on it;
 * 4. a mention of one or more mates: one new request each;
 * 5. a person in a direct channel mentioning nobody: a request to each mate there;
 * 6. a mention of people only: a post they are told about;
 * 7. anything else from a person: a post, for the feed;
 * 8. anything else from a mate: nothing.
 */
export function routePost(input: RouteInput): Route {
  if (input.closing) return { lane: "request", kind: "close" };
  const { sender } = input;
  const kinds = new Map(input.members.map((m) => [m.principalId, m.kind]));
  const mentioned = [...new Set(input.mentions)].filter((id) => id !== sender.id);
  const agents = mentioned.filter((id) => kinds.get(id) === "agent");
  const people = mentioned.filter((id) => kinds.get(id) === "user");
  const newest = [...input.open].filter((r) => isOpen(r.state)).sort((a, b) => b.createdAt - a.createdAt);
  const aimsAt = (r: OpenRequest) => agents.length === 0 || (agents.length === 1 && agents[0] === r.targetId);

  if (sender.kind === "user") {
    const owned = newest.find((r) => r.state === "input_required" && r.waitingOn === "owner" && r.targetOwnerId === sender.id && aimsAt(r));
    if (owned) return { lane: "request", kind: "owner_reply", requestId: owned.id };
  }
  const asked = newest.find(
    (r) =>
      r.askerId === sender.id &&
      ((r.state === "input_required" && r.waitingOn === "asker" && aimsAt(r)) || (agents.length === 1 && agents[0] === r.targetId)),
  );
  if (asked) return { lane: "request", kind: "asker_reply", requestId: asked.id };

  if (agents.length > 0) return { lane: "request", kind: "new", targets: agents, notify: people };
  if (sender.kind === "user" && input.channelType === "direct" && mentioned.length === 0) {
    const all = input.members.filter((m) => m.kind === "agent").map((m) => m.principalId);
    if (all.length > 0) return { lane: "request", kind: "new", targets: all, notify: [] };
  }
  if (people.length > 0) return { lane: "post", notify: people };
  if (sender.kind === "user") return { lane: "post", notify: [] };
  return { lane: "none" };
}
