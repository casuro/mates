"use client";

import type { FunctionReturnType } from "convex/server";
import { Hash } from "@phosphor-icons/react/dist/ssr/Hash";
import type { api } from "../../../convex/_generated/api";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { MateAvatar } from "./mate-avatar";
import { avatarOf, type OwnAvatar } from "@/lib/own-avatar";

// How a channel draws its members (./mate-channels, the sidebar, the
// new-channel dialog): a mate by its own face, a person by their picture.

type ChannelFace = FunctionReturnType<typeof api.mates.channels.list>[number]["faces"][number];

/** Who a principal is, for a line in the channel: a mate's look, a person's picture. */
export type Who = {
  name: string;
  kind: "user" | "agent";
  you: boolean;
  look?: { color?: string; shape?: string; avatar?: OwnAvatar | null };
  imageUrl?: string;
  /** Who they are to the reader: "Your mate", "John's mate", an email. */
  about?: string;
};

/** A mate's own face, or a person's picture, their initials while it loads or when they have none. */
export function Face({ who, size }: { who: Who; size: number }) {
  if (who.kind === "agent") {
    return <MateAvatar name={who.name} shape={who.look?.shape} avatar={avatarOf(who.look)} size={size} />;
  }
  const initials = who.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
  return (
    <Avatar style={{ width: size, height: size }} className="shrink-0">
      {who.imageUrl && <AvatarImage src={who.imageUrl} alt="" />}
      <AvatarFallback className={cn("bg-casuro-muted font-medium text-casuro-dark", size < 24 ? "text-[8px]" : "text-[10px]")}>
        {initials || "?"}
      </AvatarFallback>
    </Avatar>
  );
}

/** Up to three members' faces, overlapping, for a public channel's row. */
export function FaceStack({ faces }: { faces: ChannelFace[] }) {
  if (faces.length === 0) return <Hash weight="bold" className="size-[22px] shrink-0 p-[3px] text-casuro-dark/70" />;
  return (
    <span className="flex shrink-0 items-center">
      {faces.map((face, i) => (
        <span key={face.principalId} className={cn("rounded-full ring-2 ring-sidebar", i > 0 && "-ml-1.5")}>
          <Face who={{ name: face.name, kind: face.kind, you: false, look: face.look, imageUrl: face.imageUrl }} size={18} />
        </span>
      ))}
    </span>
  );
}
