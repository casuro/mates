"use client";

import { Bell } from "@phosphor-icons/react/ssr";
import { useState } from "react";
import { useRouter } from "next/navigation";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useQuery, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { useAccount } from "@/components/account-provider";
import { MateAvatar } from "@/components/mates/mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import NotificationStack, { type StackNotification } from "@/components/kokonutui/notification-stack";

/** How long ago, in as few characters as a card can spare. */
function ago(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days}d` : new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A card of the stack, with how to read it and where it leads. */
type Card = StackNotification & { read: () => Promise<unknown>; href: string };

export function NotificationBell() {
  const [isOpen, setIsOpen] = useState(false);
  const router = useRouter();
  const { accountId } = useAccount();

  const mateNotifies = useQuery(
    api.mates.channels.notifiesForOwner,
    accountId ? { organizationId: accountId } : "skip"
  );
  const markMateNotifyRead = useMutation(api.mates.channels.markNotifyRead);

  // What a person's mates need from them, newest first.
  const cards: Card[] = [
    ...(mateNotifies ?? []).map((notify) => ({
      id: notify.eventId,
      app: `${notify.mateName || "Your mate"} needs you`,
      title: (
        <>
          <span className="font-semibold">{notify.mateName || "Your mate"}</span> needs you
        </>
      ),
      subtitle: notify.channelType === "direct" ? `With ${notify.channelTitle}` : `In #${notify.channelTitle}`,
      body: notify.body,
      time: ago(notify.createdAt),
      icon: (
        <MateAvatar
          name={notify.mateName}
          shape={notify.mateShape}
          avatar={avatarOf(notify, "mateAvatar")}
          size={34}
        />
      ),
      read: () => markMateNotifyRead({ eventId: notify.eventId, mateId: notify.mateId }),
      href: `/mates/channels/${notify.channelId}`,
    })),
  ];
  const unreadCount = cards.length;
  const card = (id: string) => cards.find((c) => c.id === id);

  // Reading is a courtesy to the badge; a card opens either way.
  const read = (id: string) => void card(id)?.read().catch(() => {});
  const open = (id: string) => {
    const href = card(id)?.href;
    read(id);
    if (href) router.push(href);
    setIsOpen(false);
  };

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        {/* The outlined pill the Mates headers draw their gear in. */}
        <button
          type="button"
          aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : "Notifications"}
          className="relative flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/70 text-casuro-dark transition-colors hover:bg-casuro-muted"
        >
          <Bell className="size-3.5 shrink-0" />
          {unreadCount > 0 && (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-casuro-green px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-background">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="max-h-[75vh] w-[400px] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-3xl border-border/70 p-4 shadow-md"
      >
        {/* Swiping a card away, or its cross, reads it; a click opens it. */}
        <NotificationStack notifications={cards} onOpen={open} onDismiss={read} className="max-w-none" />
      </PopoverContent>
    </Popover>
  );
}
