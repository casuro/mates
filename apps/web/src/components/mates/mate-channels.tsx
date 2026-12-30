"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { TextMessagePartProvider } from "@assistant-ui/react";
import { toast } from "sonner";
import { ThinkingOrb } from "thinking-orbs";
import {
  Bell,
  BellSlash,
  GearSix,
  Hash,
  LockSimple,
  Plus,
  PencilSimple,
  SignOut,
  Trash,
  X,
} from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { LIMITS, parsePrincipal, scopeName } from "../../../convex/lib/mateChannels";
import type { ChannelEvent } from "../../../convex/lib/mateRooms";
import { Button } from "@/components/ui/button";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ChannelFeedMenu, InterestsDialog } from "./channel-feed";
import { channelName } from "@/components/mate-audit/describe";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { Face, FaceStack, type Who } from "./channel-face";
import { avatarOf } from "@/lib/own-avatar";
import { MentionComposer, TextWithMentions, inkOf, type Mentionable } from "./channel-mentions";
import { useMarkdownWithChips } from "./reply-chips";
import { MarkdownText } from "@/components/assistant-ui/elements/markdown-text";
import {
  CHANNEL_GROUP_MS,
  CHANNEL_WAKE_REFUSED,
  channelEventShown,
  channelLineText,
  channelWorkingLine,
  describeChannelEvent,
  type ChannelLinePart,
} from "@/lib/mate-chat/channels";
import { MatesSectionHeader } from "./mates-section-header";
import { SidebarSectionLabel } from "./sidebar-section";
import { MateWorking } from "./mate-working";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { MatesMark } from "@/components/auth/auth-frame";
import { EditChannelDialog, InviteDialog } from "./new-channel-dialog";

// Mates channels for a person: the
// channels they are in or watch (their mates are in them), listed in the
// mates sidebar; and one channel open, its events from their join on,
// live. Messages read the way a mate's own chat does, theirs on the right
// and everyone else's under their face; everything else that happens in a
// channel (who came and went, what was shared, approvals, reports) is one
// quiet line.

type Channel = FunctionReturnType<typeof api.mates.channels.list>[number];
type MemberRow = FunctionReturnType<typeof api.mates.channels.members>[number];

/** A channel's name: "#name", or for a direct one who else is in it (Settings > Mates names them the same way). */
export function channelTitle(channel: Pick<Channel, "type" | "name" | "others">): string {
  return channelName(channel);
}

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message.replace(/^.*Error: /, "").replace(/\s*Called by client$/, "") : fallback;
}

// --- In the sidebar ---

/**
 * Every channel the person is in or watches, under a "Channels" label in
 * the mates sidebar, named and nothing more: a lock for a private or a
 * direct one, a few members' faces for a public one. A new one is opened
 * from the "+" in the panel's header.
 */
export function SidebarChannels({ organizationId }: { organizationId: Id<"organizations"> }) {
  const router = useRouter();
  const pathname = usePathname();
  const channels = useQuery(api.mates.channels.list, { organizationId });
  const mine = (channels ?? []).filter((c) => c.member);
  return (
    <>
      <div className="mt-3">
        <SidebarSectionLabel title="Channels" />
      </div>
      <SidebarMenu className="gap-0.5">
        {channels === undefined && (
          <SidebarMenuItem>
            <SidebarMenuSkeleton showIcon />
          </SidebarMenuItem>
        )}
        {channels && mine.length === 0 && (
          <p className="px-2 py-1 text-[11px] leading-relaxed text-muted-foreground">
            None yet. Open one with people and mates from the + above, or join a public one.
          </p>
        )}
        {mine.map((channel) => {
          const href = `/mates/channels/${channel._id}`;
          return (
            <SidebarMenuItem key={channel._id}>
              <SidebarMenuButton onClick={() => router.push(href)} isActive={pathname === href} className="h-7 cursor-pointer gap-2 text-[13px]">
                {channel.type === "public" ? (
                  <FaceStack faces={channel.faces} />
                ) : (
                  <LockSimple className="size-[18px] shrink-0 p-[2px] text-casuro-dark/70" />
                )}
                <span className="truncate">{channelTitle(channel)}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </>
  );
}

// --- One channel ---

/** How much of a channel opens at first, and how much more each "earlier" adds, up to what one read returns. */
const PAGE = 50;
const READ_MAX = 200;

function useWho(organizationId: Id<"organizations">, members: MemberRow[] | undefined) {
  const people = useQuery(api.mates.directory.people, { organizationId });
  const mates = useQuery(api.mates.index.list, { organizationId });
  return useMemo(() => {
    const known = new Map<string, Who>();
    for (const p of people ?? []) known.set(p.principalId, { name: p.name, kind: "user", you: false });
    for (const m of members ?? []) {
      known.set(m.principalId, {
        name: m.name || (m.kind === "agent" ? "A mate" : "Someone"),
        kind: m.kind,
        you: m.you,
        ...(m.kind === "agent" ? { about: m.ownerIsYou ? "Your mate" : m.ownerName ? `${m.ownerName}'s mate` : "A mate" } : {}),
        ...(m.look ? { look: m.look } : {}),
        ...(m.imageUrl ? { imageUrl: m.imageUrl } : {}),
      });
    }
    const mine = new Map((mates ?? []).map((mate) => [mate._id as string, mate]));
    return (principalId: string): Who => {
      const parsed = parsePrincipal(principalId);
      const mate = parsed?.kind === "agent" ? mine.get(parsed.mateId) : undefined;
      const found = known.get(principalId);
      if (found) return mate ? { ...found, look: mate } : found;
      if (mate) return { name: mate.name, kind: "agent", you: false, look: mate };
      return { name: parsed?.kind === "agent" ? "A mate" : "Someone", kind: parsed?.kind ?? "user", you: false };
    };
  }, [people, members, mates]);
}

export function ChannelView({ organizationId, channelId }: { organizationId: Id<"organizations">; channelId: Id<"mateChannels"> }) {
  const channels = useQuery(api.mates.channels.list, { organizationId });
  const channel = channels?.find((c) => c._id === channelId);

  if (channels === undefined) return <ChannelSkeleton />;
  if (!channel) {
    return (
      <>
        <MatesSectionHeader page="Channels" />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
          <p className="text-sm font-medium text-casuro-dark">Channel not found</p>
          <p className="mt-1 text-xs text-muted-foreground">It is private, or you are no longer in it.</p>
          <Link href="/mates/channels" className="mt-3 text-sm text-muted-foreground underline-offset-4 hover:text-casuro-dark hover:underline">
            Back to channels
          </Link>
        </div>
      </>
    );
  }
  // Keyed: another channel starts at its own newest page.
  return channel.member ? <OpenChannel key={channel._id} channel={channel} organizationId={organizationId} /> : <JoinChannel channel={channel} />;
}

function ChannelSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <MatesSectionHeader page="Channels" />
      <div className="flex-1 space-y-5 p-6">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    </div>
  );
}

function JoinChannel({ channel }: { channel: Channel }) {
  const join = useMutation(api.mates.channels.join);
  const [joining, setJoining] = useState(false);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <MatesSectionHeader page={channelTitle(channel)} />
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-casuro-muted text-casuro-dark">
          <Hash className="size-5" weight="bold" />
        </span>
        <p className="mt-3 max-w-sm truncate text-base font-medium text-casuro-dark">{channelTitle(channel)}</p>
        <p className="mt-1 max-w-sm text-sm leading-relaxed text-muted-foreground">
          A public channel in your organization. Join to read and post; you see what is said from then on.
        </p>
        <Button
          disabled={joining}
          onClick={async () => {
            setJoining(true);
            try {
              await join({ channelId: channel._id });
            } catch (e) {
              toast.error(message(e, "Could not join"));
            } finally {
              setJoining(false);
            }
          }}
          className="mt-5 h-10 cursor-pointer rounded-full bg-casuro-dark px-5 text-casuro-dark-foreground hover:bg-casuro-dark/90"
        >
          {joining ? "Joining…" : "Join channel"}
        </Button>
      </div>
    </div>
  );
}

function OpenChannel({ channel, organizationId }: { channel: Channel; organizationId: Id<"organizations"> }) {
  const [limit, setLimit] = useState(PAGE);
  const page = useQuery(api.mates.channels.read, { channelId: channel._id, newest: true, limit });
  const members = useQuery(api.mates.channels.members, { channelId: channel._id });
  const myMates = useQuery(api.mates.index.list, { organizationId });
  const who = useWho(organizationId, members);
  const post = useMutation(api.mates.channels.post);
  const setMuted = useMutation(api.mates.channels.setMuted);
  const leave = useMutation(api.mates.channels.leave);
  const destroy = useMutation(api.mates.channels.destroy);
  const router = useRouter();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Your mates in this channel: they leave with you (channels.ts leave).
  const mine = new Set((myMates ?? []).map((m) => m._id as string));
  const myMatesHere = (members ?? []).filter((m) => {
    const parsed = m.kind === "agent" ? parsePrincipal(m.principalId) : null;
    return parsed?.kind === "agent" && mine.has(parsed.mateId);
  });
  const opener = parsePrincipal(channel.createdBy);
  const canEdit = (channel.member?.power ?? 0) >= 100 || (opener?.kind === "agent" && mine.has(opener.mateId));
  const muted = channel.member?.muted ?? false;
  const narrow = useIsMobile();
  // Mates woken here that have not answered yet; one that never does stops
  // showing after LIMITS.WORKING_MS, by this page's clock.
  const atWork = useQuery(api.mates.channels.working, { channelId: channel._id });
  const [now, setNow] = useState(() => Date.now());
  const [woken, setWoken] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!atWork?.length && !Object.keys(woken).length) return;
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [atWork, woken]);
  // Remembered once seen, so the face stays until the reply itself is on
  // the page (the two queries need not update together), and can move into it.
  for (const m of atWork ?? []) if (woken[m.principalId] !== m.since) setWoken((all) => ({ ...all, [m.principalId]: m.since }));
  const [editing, setEditing] = useState(false);
  const [interestsOpen, setInterestsOpen] = useState(false);

  // Hold the last page while a bigger one loads, so "earlier" does not blank the channel.
  const [shown, setShown] = useState(page);
  if (page !== undefined && page !== shown) setShown(page);

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastSeq = shown?.events.at(-1)?.seq ?? 0;
  // Stay at the newest line as lines arrive, unless the reader scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [lastSeq]);

  const send = async (body: string) => {
    pinned.current = true;
    try {
      const result = await post({ channelId: channel._id, body });
      for (const wake of result.wakes) {
        if (!wake.woken) toast.message(`${who(wake.targetId).name} ${CHANNEL_WAKE_REFUSED[wake.reason] ?? "was not woken"}.`);
      }
      return true;
    } catch (e) {
      toast.error(message(e, "Could not send"));
      return false;
    }
  };

  const toggleMute = async () => {
    try {
      await setMuted({ channelId: channel._id, muted: !muted });
    } catch (e) {
      toast.error(message(e, "Could not change that"));
    }
  };

  const doLeave = async () => {
    try {
      await leave({ channelId: channel._id });
      toast.success(`Left ${channelTitle(channel)}`);
    } catch (e) {
      toast.error(message(e, "Could not leave"));
    }
  };

  const doDelete = async () => {
    setDeleting(true);
    try {
      await destroy({ channelId: channel._id });
      toast.success(`Deleted ${channelTitle(channel)}`);
      router.push("/mates/channels");
    } catch (e) {
      toast.error(message(e, "Could not delete the channel"));
      setDeleting(false);
    }
  };

  const events = shown?.events ?? [];
  // Invites are followed by a "joined" line, and going from watching to
  // taking part is the post itself, so neither gets a line.
  const lines = events.filter(channelEventShown);
  const answered = (principalId: string, since: number) =>
    lines.some((e) => e.type === "channel.message" && e.senderId === principalId && e.createdAt >= since);
  const busy = Object.entries(woken)
    .filter(([principalId, since]) => now - since < LIMITS.WORKING_MS && !answered(principalId, since))
    .map(([principalId, since]) => ({ principalId, since }));
  // A reply to a wake: its avatar is where the working face lands.
  const replies = new Set<string>();
  for (const [principalId, since] of Object.entries(woken)) {
    const reply = lines.find((e) => e.type === "channel.message" && e.senderId === principalId && e.createdAt >= since);
    if (reply) replies.add(reply._id);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <MatesSectionHeader
        page={channelTitle(channel)}
        {...(canEdit ? { onPageClick: () => setEditing(true), pageClickLabel: "Edit channel" } : {})}
        actions={
          <>
            <MembersPill
              members={members}
              who={who}
              organizationId={organizationId}
              channelId={channel._id}
              canInvite={(channel.member?.power ?? 0) >= 10}
              canManage={channel.canManage}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label="Channel settings" title="Channel settings" className={`${HEADER_PILL} w-8 justify-center px-0 sm:px-0`}>
                  <GearSix className="size-3.5 shrink-0" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52 rounded-xl p-1">
                {/* Settings need owner power: whoever opened it, an admin, or the owner of the mate that opened it. */}
                {canEdit && (
                  <DropdownMenuItem onSelect={() => setEditing(true)} className={MENU_ITEM}>
                    <PencilSimple className="size-3.5" />
                    Edit channel
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => void toggleMute()} className={MENU_ITEM}>
                  {muted ? <Bell className="size-3.5" /> : <BellSlash className="size-3.5" />}
                  {muted ? "Unmute" : "Mute"}
                </DropdownMenuItem>
                <ChannelFeedMenu channelId={channel._id} onEditInterests={() => setInterestsOpen(true)} />
                <DropdownMenuSeparator className="my-1" />
                {/* Your mates here leave with you: no mate stays in a channel without its owner. */}
                <DropdownMenuItem
                  onSelect={() => void doLeave()}
                  title={myMatesHere.length > 0 ? `${myMatesHere.map((m) => m.name).join(" and ")} ${myMatesHere.length > 1 ? "leave" : "leaves"} with you` : undefined}
                  className={MENU_ITEM}
                >
                  <SignOut className="size-3.5" />
                  {myMatesHere.length > 0 ? `Leave with ${myMatesHere.length > 1 ? "your mates" : myMatesHere[0].name}` : "Leave channel"}
                </DropdownMenuItem>
                {/* Its owner, its admins and org admins (channels.ts destroy). */}
                {channel.canManage && (
                  <DropdownMenuItem
                    onSelect={() => setConfirmingDelete(true)}
                    className={cn(MENU_ITEM, "text-destructive focus:bg-destructive/10 focus:text-destructive")}
                  >
                    <Trash className="size-3.5 text-destructive" />
                    Delete channel
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      <EditChannelDialog channel={channel} open={editing} onOpenChange={setEditing} />
      <InterestsDialog organizationId={organizationId} open={interestsOpen} onOpenChange={setInterestsOpen} />
      <AlertDialog open={confirmingDelete} onOpenChange={(o) => !deleting && setConfirmingDelete(o)}>
        <AlertDialogContent className="rounded-3xl sm:max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {channelTitle(channel)}?</AlertDialogTitle>
            <AlertDialogDescription>
              It goes away for everyone in it, and anything a mate was asked here is canceled. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting} className="rounded-full shadow-none">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void doDelete();
              }}
              className="rounded-full bg-destructive text-white hover:bg-destructive/90"
            >
              {deleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        // Positioned, so the quiet lines' screen-reader spans (absolute) stay inside
        // it and never stretch the page; without it the whole page scrolled.
        className="relative min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-3xl px-3 py-4 sm:px-6">
          {shown === undefined ? (
            <div className="space-y-5 py-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          ) : (
            <>
              {"earlier" in shown && shown.earlier ? (
                <div className="mb-3 flex justify-center">
                  {limit < READ_MAX ? (
                    <button
                      type="button"
                      onClick={() => {
                        pinned.current = false;
                        setLimit((l) => Math.min(READ_MAX, l + PAGE));
                      }}
                      className="cursor-pointer rounded-full px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-casuro-muted hover:text-casuro-dark"
                    >
                      Show earlier
                    </button>
                  ) : (
                    <span className="text-xs text-muted-foreground">Only the latest {READ_MAX} events show here.</span>
                  )}
                </div>
              ) : null}
              {lines.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">Nothing here yet.</p>}
              <ol className="pb-4 text-[15px] leading-relaxed">
                {lines.map((event, i) => (
                  <li key={event._id}>
                    <EventLine event={event} previous={lines[i - 1]} next={lines[i + 1]} who={who} newest={replies.has(event._id)} />
                  </li>
                ))}
              </ol>
              {/* A mate woken here and not yet answered: its face at work, as
                  in a mate's own chat, in the place its reply will take. The
                  reply's avatar then collapses that face to a dot and grows
                  in (ArrivingFace). */}
              {busy.map((m) => {
                const mate = who(m.principalId);
                return (
                  <div key={m.principalId} className="mb-4 grid grid-cols-[28px_minmax(0,1fr)] gap-2 px-2" aria-label={`${mate.name} is working`}>
                    <span className="-mt-2">
                      <MateWorking name={mate.name} shape={mate.look?.shape} avatar={avatarOf(mate.look)} />
                    </span>
                  </div>
                );
              })}
            </>
          )}
        </div>
      </div>

      <div className="mx-auto w-full max-w-3xl space-y-2 px-2 pt-1 pb-3 sm:px-4 sm:pb-4">
        {/* On a phone the channel's name would wrap the box to two lines; the label keeps it. */}
        <MentionComposer
          label={`Message ${channelTitle(channel)}`}
          placeholder={narrow ? "Message" : `Message ${channelTitle(channel)}`}
          members={(members ?? []).map((m) => ({ ...who(m.principalId), id: m.principalId }))}
          onSend={send}
          // The line on top, as in a mate's own chat: who is at work
          // while a woken mate has not answered, how to wake one otherwise.
          note={
            busy.length > 0 ? (
              <div className="flex h-9 items-center gap-2 pr-3 pl-2.5 text-xs text-casuro-dark/70">
                <ThinkingOrb state="working" size={20} className="shrink-0" aria-hidden />
                <ShimmerText className="min-w-0 truncate">{channelWorkingLine(busy.map((m) => who(m.principalId).name))}</ShimmerText>
              </div>
            ) : (
              <div className="flex h-9 items-center gap-2 px-3 text-xs text-casuro-dark/60">
                <MatesMark className="size-3.5 shrink-0" />
                <p className="min-w-0 truncate">Mention a mate with @ to ask it something</p>
              </div>
            )
          }
          noteKey={busy.length > 0 ? "working" : "hint"}
        />
      </div>
    </div>
  );
}

/** A pill in the page header, the one a mate's own page draws ("Hide workspace", its settings). */
const HEADER_PILL =
  "flex h-8 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 px-2.5 text-xs font-medium text-casuro-dark transition-colors hover:bg-casuro-muted sm:px-3";
/** One row of the channel's menus: a small icon and a word, on one line. */
const MENU_ITEM = "h-8 gap-2 rounded-md px-2 text-[13px]";

function MembersPill({
  members,
  who,
  organizationId,
  channelId,
  canInvite,
  canManage,
}: {
  members: MemberRow[] | undefined;
  who: (id: string) => Who;
  organizationId: Id<"organizations">;
  channelId: Id<"mateChannels">;
  canInvite: boolean;
  /** May take anyone out: the channel's owner, its admins, an org admin. */
  canManage: boolean;
}) {
  const [inviting, setInviting] = useState(false);
  const remove = useMutation(api.mates.channels.remove);
  const takeOut = async (m: MemberRow) => {
    try {
      await remove({ channelId, principalId: m.principalId });
      toast.success(`${m.name} was taken out of the channel`);
    } catch (e) {
      toast.error(message(e, "Could not take them out"));
    }
  };
  const sorted = [...(members ?? [])].sort((a, b) => b.power - a.power || a.name.localeCompare(b.name));
  const inIt = useMemo(() => new Set((members ?? []).map((m) => m.principalId)), [members]);
  return (
    <>
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" title="In this channel" className={`${HEADER_PILL} tabular-nums`}>
            {members ? `${members.length} ${members.length === 1 ? "member" : "members"}` : "Members"}
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-60 rounded-xl p-1">
          <ul className="max-h-80 overflow-y-auto">
            {sorted.map((m) => (
              <li key={m.principalId} className="group flex h-8 min-w-0 items-center gap-2 rounded-md px-1.5">
                {/* One slot for every face and the invite "+", so the names line up. */}
                <span className="flex w-5 shrink-0 justify-center">
                  <Face who={who(m.principalId)} size={20} />
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-casuro-dark">
                  {m.name || who(m.principalId).name}
                  {(m.you || m.kind === "agent") && (
                    <span className="text-muted-foreground">
                      {" "}
                      {m.you ? "(you)" : m.ownerIsYou ? "· yours" : m.ownerName ? `· ${m.ownerName.split(" ")[0]}'s` : "· mate"}
                    </span>
                  )}
                </span>
                {/* Your own mate, or anyone when you run the channel: take them out. You leave from the settings menu. */}
                {!m.you && (canManage || (m.kind === "agent" && m.ownerIsYou)) && (
                  <button
                    type="button"
                    onClick={() => void takeOut(m)}
                    aria-label={`Remove ${m.name} from this channel`}
                    title="Remove from channel"
                    className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-casuro-muted hover:text-casuro-dark"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {/* Inviting is for people taking part; one watching posts first. */}
          <button
            type="button"
            disabled={!canInvite}
            onClick={() => setInviting(true)}
            title={canInvite ? undefined : "Post in the channel to take part, then invite"}
            className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-1.5 text-[13px] text-casuro-dark transition-colors hover:bg-casuro-muted disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
          >
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-casuro-muted">
              <Plus className="size-3" weight="bold" />
            </span>
            Invite people or mates
          </button>
        </PopoverContent>
      </Popover>
      <InviteDialog organizationId={organizationId} channelId={channelId} members={inIt} open={inviting} onOpenChange={setInviting} />
    </>
  );
}

function clock(at: number): string {
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// Lines by one sender within a few minutes read as one block, under one name.
const GROUP_MS = CHANNEL_GROUP_MS;

/** Whether two messages read as one block: the same sender, a few minutes apart. */
function sameBlock(a: ChannelEvent | undefined, b: ChannelEvent | undefined): boolean {
  return a?.type === "channel.message" && b?.type === "channel.message" && a.senderId === b.senderId && Math.abs(b.createdAt - a.createdAt) < GROUP_MS;
}


function EventLine({
  event,
  previous,
  next,
  who,
  newest = false,
}: {
  event: ChannelEvent;
  previous?: ChannelEvent;
  next?: ChannelEvent;
  who: (id: string) => Who;
  /** The sender's latest message here: its avatar is where the sender's working face lands. */
  newest?: boolean;
}) {
  if (event.type !== "channel.message") {
    const parts = describe(event);
    if (!parts) return null;
    // One centred line; everyone it names is their face, as in the messages
    // around it, with the names in its tooltip and for a screen reader.
    return (
      <div className="px-4 py-1 text-center text-xs leading-relaxed text-muted-foreground">
        <p title={lineText(parts, who)}>
          <span className="sr-only">{lineText(parts, who)}</span>
          <span aria-hidden>
            {parts.map((part, i) =>
              typeof part === "string" ? (
                <span key={i}>{i > 0 ? " " : ""}{part}</span>
              ) : (
                <span key={i} className={cn("inline-block align-[-3px]", i > 0 && "ml-1")}>
                  <Face who={who(part.member)} size={16} />
                </span>
              ),
            )}
          </span>
          <span className="ml-1.5 whitespace-nowrap text-muted-foreground/60">{clock(event.createdAt)}</span>
        </p>
        {event.type === "channel.approval" && event.attrs?.reason === "requested" && event.body && (
          <p className="text-casuro-dark/70">&ldquo;{event.body}&rdquo;</p>
        )}
      </div>
    );
  }
  const sender = who(event.senderId);
  const continued = sameBlock(previous, event);
  const last = !sameBlock(event, next);
  // Your messages are dark bubbles on the right, so they stand apart from
  // the many voices in a channel. Everyone else's are soft bubbles on the left,
  // their name above the first in their own colour and their face beside
  // the last, so a run of messages reads as one voice.
  if (sender.you) {
    return (
      <div
        title={clock(event.createdAt)}
        className={cn("grid grid-cols-[minmax(72px,1fr)_auto] px-2", continued ? "mt-1.5" : "mt-5")}
      >
        <div className="col-start-2 min-w-0 rounded-xl bg-casuro-dark px-4 py-2.5 whitespace-pre-wrap break-words text-casuro-dark-foreground">
          <TextWithMentions text={event.body ?? ""} members={mentioned(event, who)} dark />
        </div>
      </div>
    );
  }
  const ink = inkOf(sender);
  return (
    <div title={clock(event.createdAt)} className={cn("grid grid-cols-[28px_minmax(0,1fr)] items-end gap-2 px-2", continued ? "mt-1.5" : "mt-5")}>
      <span className="pb-0.5">
        {last && (newest ? <ArrivingFace who={sender} at={event.createdAt} /> : <Face who={sender} size={28} />)}
      </span>
      <div className="min-w-0">
        {!continued && (
          <p className="mb-1 truncate pl-4 text-xs" style={ink ? { color: ink } : undefined}>
            {sender.name}
          </p>
        )}
        <div className="w-fit max-w-[85%] rounded-xl bg-casuro-muted px-4 py-2.5 leading-relaxed break-words text-casuro-dark">
          <MessageBody body={event.body ?? ""} mentions={event.attrs?.mentions ?? []} who={who} />
        </div>
      </div>
    </div>
  );
}

/** How recent a reply must be, when the page first draws it, to arrive with the working face's collapse. */
const ARRIVING_MS = 15_000;

/**
 * The avatar of a reply that just landed in place of its mate's working
 * face: that face, settled, collapses to a dot the way it does in a mate's
 * own chat, and the avatar grows in where it was. A reply already there
 * when the page opens is just its avatar.
 */
function ArrivingFace({ who, at }: { who: Who; at: number }) {
  const [phase, setPhase] = useState<"working" | "collapsing" | "face">(() => (Date.now() - at < ARRIVING_MS ? "working" : "face"));
  useEffect(() => {
    if (phase !== "working") return;
    const frame = requestAnimationFrame(() => setPhase("collapsing"));
    return () => cancelAnimationFrame(frame);
  }, [phase]);
  if (phase === "face") {
    return (
      <motion.span className="block" initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 500, damping: 28 }}>
        <Face who={who} size={28} />
      </motion.span>
    );
  }
  return (
    <AnimatePresence onExitComplete={() => setPhase("face")}>
      {phase === "working" && (
        <span key="working" className="-mt-2 block">
          <MateWorking name={who.name} shape={who.look?.shape} avatar={avatarOf(who.look)} settled />
        </span>
      )}
    </AnimatePresence>
  );
}

/** A message's markdown, the members it mentioned drawn as their chips (reply-chips.tsx, as a mate's replies are). */
function MessageBody({ body, mentions, who }: { body: string; mentions: readonly string[]; who: (id: string) => Who }) {
  const members = useMemo<Mentionable[]>(() => mentions.map((id) => ({ ...who(id), id })), [mentions, who]);
  const chips = useMarkdownWithChips([], members);
  return (
    <TextMessagePartProvider text={body}>
      <MarkdownText {...chips} />
    </TextMessagePartProvider>
  );
}

/** The members a message mentioned, as its chips draw them. */
function mentioned(event: ChannelEvent, who: (id: string) => Who): Mentionable[] {
  return (event.attrs?.mentions ?? []).map((id) => ({ ...who(id), id }));
}

/** One quiet line for whatever is not a message (lib/mate-chat/channels), a share's scope named by its plugin. */
function describe(event: ChannelEvent): ChannelLinePart[] | null {
  return describeChannelEvent(event, scopeName);
}

/** A line's words as plain text, names and all: its tooltip, and what a screen reader hears. */
function lineText(parts: ChannelLinePart[], who: (id: string) => Who): string {
  return channelLineText(parts, (id) => who(id).name);
}
