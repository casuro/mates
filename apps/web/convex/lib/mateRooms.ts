// The room service's shape and its pure rules:
// who may do what in a channel, what a member may read, and
// who a message addresses. No server imports, so the tests and the Flue
// side can use it as it is; convex/mates/channels.ts implements it against
// the database.

import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { POWER, POWER_TO, type ChannelType, type PrincipalId, type PrincipalKind } from "./mateChannels";

/** Whoever acts: always named by trusted code, never by a model's input. */
export type Principal = { id: PrincipalId; kind: PrincipalKind };

export type EventAttrs = {
  targetId?: string;
  scope?: string;
  level?: string;
  hop?: number;
  idempotencyKey?: string;
  mentions?: string[];
  reason?: string;
  budgetEventId?: string;
  /** A share from use_ability: which ability, and its argument names (never values). */
  ability?: string;
  argKeys?: string[];
  /** The router's lane, the request a message belongs to, and a channel.request's new state. */
  lane?: "request" | "post" | "none";
  requestId?: string;
  state?: string;
};

export type ChannelEvent = {
  _id: Id<"mateChannelEvents">;
  channelId?: Id<"mateChannels">;
  seq: number;
  type: string;
  senderId: PrincipalId;
  senderKind: PrincipalKind;
  body?: string;
  attrs?: EventAttrs;
  createdAt: number;
};

export type Member = {
  principalId: PrincipalId;
  kind: PrincipalKind;
  power: number;
  joinedAt: number;
  historyFromSeq: number;
  muted: boolean;
};

/**
 * What appending a message hands back. Step 3 wakes `addressed` (agents
 * only, never the sender) with `hop` and the budget the message draws on;
 * a human message starts a new budget of its own.
 */
export type Appended = {
  eventId: Id<"mateChannelEvents">;
  seq: number;
  channelId: Id<"mateChannels">;
  sender: Principal;
  human: boolean;
  mentions: PrincipalId[];
  addressed: PrincipalId[];
  hop: number;
  /**
   * The human message whose turn budget this one draws on: its own id when
   * it starts one, absent in a channel no human has posted in (the hourly
   * cap applies there instead).
   */
  budgetEventId?: string;
};

/**
 * What trusted code adds to an agent's message (step 3's dispatch): the hop
 * of the mention chain it answers and the human message whose budget it
 * draws on. A human message ignores both: it starts a new budget at hop 0.
 */
export type AppendTrusted = { hop?: number; budgetEventId?: string; idempotencyKey?: string };

/** A refusal that is audited, so it is returned rather than thrown: a throw would undo the audit row. */
export type Refused = { ok: false; reason: string };

export type CreateOptions = {
  type: ChannelType;
  name?: string;
  purpose?: string;
  members: PrincipalId[];
  originConversationId?: string;
  /** Members that are receiving mates named by trusted code for a request: no reach check. */
  receiving?: PrincipalId[];
  /** Each person in it, whoever opens it too, comes with the mate that takes their requests (requests.ts receivingMate). */
  withMates?: boolean;
};

export type Created = {
  ok: true;
  channelId: Id<"mateChannels">;
  members: PrincipalId[];
  /** The agents the opening addresses: every agent it names, never the creator (step 3 wakes them). */
  addressed: PrincipalId[];
};

/**
 * The plan's Channels interface, over a context the caller supplies. `by`,
 * `creator`, `sender` and `reader` are principals trusted code resolved
 * (the signed-in user, or a mate named by the server secret). `wake` is
 * step 3's: it is a Convex action calling Flue's verified webhook.
 */
export interface Channels<Ctx, ReadCtx = Ctx> {
  create(ctx: Ctx, creator: Principal, opts: CreateOptions): Promise<Created | Refused>;
  invite(ctx: Ctx, by: Principal, channelId: Id<"mateChannels">, principalId: PrincipalId): Promise<{ ok: true } | Refused>;
  remove(ctx: Ctx, by: Principal, channelId: Id<"mateChannels">, principalId: PrincipalId): Promise<void>;
  append(ctx: Ctx, channelId: Id<"mateChannels">, sender: Principal, body: string, trusted?: AppendTrusted): Promise<Appended>;
  read(ctx: ReadCtx, channelId: Id<"mateChannels">, reader: PrincipalId, opts: { after?: number; limit?: number }): Promise<ChannelEvent[]>;
  members(ctx: ReadCtx, channelId: Id<"mateChannels">): Promise<Member[]>;
}

export const NAME_MAX = 80;
export const PURPOSE_MAX = 1000;
export const BODY_MAX = 8000;
export const MEMBERS_MAX = 50;
export const READ_DEFAULT = 50;
export const READ_MAX = 200;

/** Why a channel.member event was written, in attrs.reason. */
export type MemberReason = "create" | "join" | "invite" | "observe" | "leave" | "remove" | `power:${number}`;

/** Agents are never above participant, whatever they are given. */
export function capPower(kind: PrincipalKind, power: number): number {
  return kind === "agent" ? Math.min(power, POWER.PARTICIPANT) : power;
}

/** Invite is for users at participant or above; agents name members when they open a channel instead. */
export function inviteRefusal(by: { kind: PrincipalKind; power: number | null }): string | null {
  if (by.kind === "agent") return "Mates cannot invite. Name every member when the channel is opened.";
  if (by.power === null) return "You are not in this channel.";
  if (by.power < POWER_TO.INVITE) return "Post in the channel first to invite people.";
  return null;
}

/**
 * Whether `by` may remove `target` from a channel, as a reason when not.
 * Agents remove nobody. An owner may take their own mate out; otherwise it
 * needs remove power above the target's, or an org admin. An owner watching
 * one of their mates stays while the mate does: no agent is in a channel
 * without its owner (Decisions).
 */
export function removeRefusal(
  by: { kind: PrincipalKind; power: number | null; orgAdmin: boolean; ownsTarget: boolean },
  target: { power: number; ownsAgentHere: boolean; self: boolean },
): string | null {
  if (by.kind === "agent") return "Mates cannot remove members.";
  if (target.ownsAgentHere) {
    return target.self
      ? "Your mate is in this channel, so you stay in it. Mute it, or take your mate out first."
      : "Their mate is in this channel. Take the mate out first.";
  }
  if (target.self || by.ownsTarget || by.orgAdmin) return null;
  if (by.power === null) return "You are not in this channel.";
  if (by.power < POWER_TO.REMOVE || by.power <= target.power) return "You cannot remove members of this channel.";
  return null;
}

/** The seq range a member may read: from their join on, after `after`, at most READ_MAX. */
export function readWindow(historyFromSeq: number, opts: { after?: number; limit?: number }): { from: number; limit: number } {
  const from = Math.max(historyFromSeq, Math.floor(opts.after ?? 0) + 1);
  const limit = Math.min(READ_MAX, Math.max(1, Math.floor(opts.limit ?? READ_DEFAULT)));
  return { from, limit };
}

const NAME_CHAR = /[\p{L}\p{N}_]/u;

/**
 * The members a message mentions, as principal ids: `@<principal id>`, or
 * `@` and a member's name (any case, the longest name that fits, ending at
 * a word boundary), the `@` starting a word. Two members with the same name are both mentioned.
 */
export function parseMentions(body: string, members: { principalId: PrincipalId; name: string }[]): PrincipalId[] {
  const named = members
    .map((m) => ({ ...m, name: m.name.trim().toLowerCase() }))
    .filter((m) => m.name)
    .sort((a, b) => b.name.length - a.name.length);
  const lower = body.toLowerCase();
  const found = new Set<PrincipalId>();
  for (let at = lower.indexOf("@"); at >= 0; at = lower.indexOf("@", at + 1)) {
    // An "@" inside a word (an email address) mentions nobody.
    if (at > 0 && NAME_CHAR.test(body.charAt(at - 1))) continue;
    const rest = body.slice(at + 1);
    const byId = members.find((m) => rest.startsWith(m.principalId) && !NAME_CHAR.test(rest.charAt(m.principalId.length)));
    if (byId) {
      found.add(byId.principalId);
      continue;
    }
    const restLower = lower.slice(at + 1);
    const match = named.find((m) => restLower.startsWith(m.name) && !NAME_CHAR.test(rest.charAt(m.name.length)));
    if (match) for (const m of named) if (m.name === match.name) found.add(m.principalId);
  }
  return [...found];
}

/**
 * The agents a message wakes: the agents it mentions; in a direct
 * channel a message that mentions nobody else wakes every agent instead.
 * Never the sender itself.
 */
export function addressedAgents(
  type: ChannelType,
  sender: PrincipalId,
  members: { principalId: PrincipalId; kind: PrincipalKind }[],
  mentions: PrincipalId[],
  /** The channel's work was reported back: an agent's post wakes only who it mentions, so two mates do not trade acknowledgements. */
  reported = false,
): PrincipalId[] {
  const agents = members.filter((m) => m.kind === "agent" && m.principalId !== sender).map((m) => m.principalId);
  const mentioned = mentions.filter((id) => id !== sender);
  return type === "direct" && mentioned.length === 0 && !reported ? agents : agents.filter((id) => mentioned.includes(id));
}

/** Trimmed text within a limit; empty is undefined, too long is refused. */
/**
 * A channel name the way Slack keeps them: lowercase letters, numbers,
 * "-" and "_", a "-" for each run of spaces, and no dash at either end.
 * `typing` keeps a trailing dash, so a name can be typed a word at a time.
 */
export function channelSlug(name: string, typing = false): string {
  const slug = name
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-+/, "");
  return typing ? slug : slug.replace(/-+$/, "");
}

export function cleanText(text: string | undefined, max: number, what: string): string | undefined {
  const trimmed = text?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > max) throw new ConvexError(`${what} is too long (at most ${max} characters).`);
  return trimmed;
}
