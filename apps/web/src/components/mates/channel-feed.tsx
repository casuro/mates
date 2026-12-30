"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Item, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Textarea } from "@/components/ui/textarea";

// The feed's controls:
// in a channel's settings, what this person hears about from it;
// a dialog for what they care about across every channel, which the
// screen reads; and, at the foot of the sidebar, the notices they got
// lately, to rate, which the screen reads too.

const WATCH = [
  { value: "relevant", label: "What concerns me", hint: "Your mate tells you when a post bears on what you care about" },
  { value: "all", label: "Every post, each morning", hint: "In your morning digest" },
  { value: "off", label: "Nothing", hint: "Only requests to your mates" },
] as const;
type Watch = (typeof WATCH)[number]["value"];

/** The radio group for a channel's settings menu, and a way into what you care about. */
export function ChannelFeedMenu({ channelId, onEditInterests }: { channelId: Id<"mateChannels">; onEditInterests: () => void }) {
  const watch = useQuery(api.mates.feed.myWatch, { channelId });
  const setWatch = useMutation(api.mates.feed.setWatch);
  if (watch === null || watch === undefined) return null;
  return (
    <>
      <DropdownMenuSeparator className="my-1" />
      <DropdownMenuLabel className="px-2 pt-0.5 pb-1 text-[11px] font-medium text-muted-foreground">Tell me about posts here</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={watch}
        onValueChange={(value) => void setWatch({ channelId, watch: value as Watch }).catch(() => toast.error("Could not change it"))}
      >
        {WATCH.map((w) => (
          <DropdownMenuRadioItem key={w.value} value={w.value} title={w.hint} className="h-8 rounded-md text-[13px]">
            {w.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuItem onSelect={onEditInterests} className="h-8 rounded-md pl-8 text-[13px]">
        What I care about…
      </DropdownMenuItem>
    </>
  );
}

/** What a person wants their mates to watch for, in a few words, for every channel in the organization. */
export function InterestsDialog({ organizationId, open, onOpenChange }: { organizationId: Id<"organizations">; open: boolean; onOpenChange: (open: boolean) => void }) {
  const current = useQuery(api.mates.feed.myInterests, open ? { organizationId } : "skip");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>What you care about</DialogTitle>
          <DialogDescription>
            When someone posts in a channel without asking a mate, your mate tells you if it bears on this. Until you say, you get a morning digest only.
          </DialogDescription>
        </DialogHeader>
        {/* Keyed on what was saved, so the field starts from it once it has loaded. */}
        <InterestsForm key={current ? "loaded" : "loading"} organizationId={organizationId} initial={current?.summary ?? ""} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function InterestsForm({ organizationId, initial, onDone }: { organizationId: Id<"organizations">; initial: string; onDone: () => void }) {
  const save = useMutation(api.mates.feed.setInterests);
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await save({ organizationId, summary: text });
      toast.success("Saved");
      onDone();
    } catch {
      toast.error("Could not save");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value.slice(0, 300))}
        rows={4}
        placeholder="Fundraising and investor meetings; anything about the SF trip; questions about the mobile app"
        className="resize-none rounded-lg shadow-none"
      />
      <p className="-mt-2 text-right text-[11px] text-muted-foreground tabular-nums">{text.length}/300</p>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} className="rounded-full shadow-none">
          Cancel
        </Button>
        <Button type="button" disabled={busy} onClick={() => void submit()} className="rounded-full bg-casuro-dark text-casuro-dark-foreground hover:bg-casuro-dark/90">
          {busy ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}

/** The channel notices a person got in the last day and has not rated: rating them tunes what they hear next. */
export function SidebarNotices({ organizationId }: { organizationId: Id<"organizations"> }) {
  const notices = useQuery(api.mates.feed.recent, { organizationId });
  const rate = useMutation(api.mates.feed.rate);
  if (!notices?.length) return null;
  const send = (noticeId: Id<"mateNotices">, feedback: "useful" | "not_useful") =>
    void rate({ noticeId, feedback }).then(
      () => toast.success(feedback === "useful" ? "You'll hear more like this" : "You'll hear less like this"),
      () => toast.error("Could not save"),
    );
  return (
    <div className="space-y-1.5">
      <p className="px-1 text-[11px] font-medium text-muted-foreground">From your channels</p>
      <ItemGroup className="gap-1.5">
        {notices.map((n) => (
          <Item key={n.noticeId} role="listitem" variant="outline" size="sm" className="gap-2 rounded-lg px-2.5 py-2">
            <ItemContent className="min-w-0 gap-0.5">
              <ItemTitle className="w-full text-xs leading-snug text-casuro-dark">
                {n.channelId ? (
                  <Link href={`/mates/channels/${n.channelId}`} className="min-w-0 truncate hover:underline">
                    {n.title}
                  </Link>
                ) : (
                  <span className="min-w-0 truncate">{n.title}</span>
                )}
              </ItemTitle>
              {n.reason && <ItemDescription className="text-[11px] leading-snug">{n.reason}</ItemDescription>}
            </ItemContent>
            <ItemFooter className="gap-1.5">
              <Button type="button" variant="outline" onClick={() => send(n.noticeId, "not_useful")} className="h-7 flex-1 rounded-full px-2 text-xs shadow-none">
                Less like this
              </Button>
              <Button type="button" onClick={() => send(n.noticeId, "useful")} className="h-7 flex-1 rounded-full bg-casuro-dark px-2 text-xs text-casuro-dark-foreground hover:bg-casuro-dark/90">
                Useful
              </Button>
            </ItemFooter>
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}
