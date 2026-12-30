import { useMemo } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api, type Id } from "./convex";
import { PLUGIN_CATALOG } from "./plugin-catalog";

// Channels as the phone reads them: the shapes Convex hands back, and who
// each member is, for the faces and names a channel draws
// (apps/web/src/components/mates/mate-channels.tsx useWho).

export type Channel = FunctionReturnType<typeof api.mates.channels.list>[number];
export type ChannelMember = FunctionReturnType<typeof api.mates.channels.members>[number];
export type ChannelEvent = FunctionReturnType<typeof api.mates.channels.read>["events"][number];

/** Who a principal is, for a line in the channel: a mate's look, a person's picture. */
export interface Who {
  principalId: string;
  name: string;
  kind: "user" | "agent";
  you: boolean;
  look?: { color?: string; shape?: string };
  imageUrl?: string;
}

/** What a share's scope is called: its plugin's name, else the scope as written. */
export function scopeName(scope: string): string {
  return PLUGIN_CATALOG.find((plugin) => plugin.id === scope)?.name ?? scope;
}

/** Who each principal in a channel is: its members first, then anyone else in the organisation by name. */
export function useWho(organizationId: Id<"organizations">, members: readonly ChannelMember[] | undefined): (principalId: string) => Who {
  const people = useQuery(api.mates.directory.people, { organizationId });
  return useMemo(() => {
    const known = new Map<string, Who>();
    for (const person of people ?? []) known.set(person.principalId, { principalId: person.principalId, name: person.name, kind: "user", you: false });
    for (const member of members ?? []) {
      known.set(member.principalId, {
        principalId: member.principalId,
        name: member.name || (member.kind === "agent" ? "A mate" : "Someone"),
        kind: member.kind,
        you: member.you,
        ...(member.look ? { look: member.look } : {}),
        ...(member.imageUrl ? { imageUrl: member.imageUrl } : {}),
      });
    }
    return (principalId: string) => known.get(principalId) ?? { principalId, name: "Someone", kind: "user" as const, you: false };
  }, [people, members]);
}
