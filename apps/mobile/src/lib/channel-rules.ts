// What a person may do in a channel, and how its name is written, as the
// server decides it (apps/web/convex/lib/mateRooms.ts, mates/channels.ts).
// The server refuses the rest anyway; the phone does not offer it. Pure, so
// tests/mobile-channels.test.mjs can hold it to the server's own rules.

/** What an action needs (convex/lib/mateChannels.ts POWER_TO). */
const INVITE = 10;
const REMOVE = 50;
const SETTINGS = 100;

/** The most a name, a description and a new channel's members may be (mateRooms.ts). */
export const NAME_MAX = 80;
export const PURPOSE_MAX = 1000;
export const MEMBERS_MAX = 50;

/** A name as a channel takes it: "Design Team" is "design-team". While typing, a dash at the end stays. */
export function channelSlug(name: string, typing = false): string {
  const slug = name
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-+/, "");
  return typing ? slug : slug.replace(/-+$/, "");
}

interface Standing {
  member: { power: number } | null;
  canManage: boolean;
}

/** Someone who manages a channel without the power for it there is an admin of the organization. */
function orgAdmin({ member, canManage }: Standing): boolean {
  return canManage && (member?.power ?? 0) < REMOVE;
}

/** Someone only watching their mate posts first, then invites. */
export function canInvite(channel: Standing): boolean {
  return (channel.member?.power ?? -1) >= INVITE || orgAdmin(channel);
}

/** Its owner, an admin of the organization, or the owner of the mate that opened it. */
export function canEdit(channel: Standing & { createdBy: string }, myMates: readonly string[]): boolean {
  return (channel.member?.power ?? 0) >= SETTINGS || orgAdmin(channel) || myMates.includes(channel.createdBy);
}

/** Your own mate, or anyone below you when you run the channel. Leaving is its own action. */
export function canRemove(channel: Standing, target: { you: boolean; power: number; ownerIsYou?: boolean }): boolean {
  if (target.you) return false;
  if (target.ownerIsYou || orgAdmin(channel)) return true;
  return channel.canManage && (channel.member?.power ?? 0) > target.power;
}

/** The public channels a person is not in yet. */
export function toJoin<C extends { type: string; member: unknown }>(channels: readonly C[]): C[] {
  return channels.filter((channel) => channel.type === "public" && !channel.member);
}

/** "Melon leaves", "Melon and Kiwi leave". */
export function namesThat(names: readonly string[], one: string, many: string): string {
  if (names.length === 1) return `${names[0]} ${one}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} ${many}`;
}

/** People before mates: a mate invited first brings its owner to watch, who could then not be invited. */
export function inviteOrder<P extends { kind: "user" | "agent" }>(picked: readonly P[]): P[] {
  return [...picked.filter((p) => p.kind === "user"), ...picked.filter((p) => p.kind === "agent")];
}
