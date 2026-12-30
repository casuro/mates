"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { useUser } from "@clerk/nextjs";
import { toast } from "sonner";
import { Check, Globe, LockSimple, MagnifyingGlass } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { channelSlug } from "../../../convex/lib/mateRooms";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { AutoHeight } from "@/components/ui/auto-height";
import { channelName } from "@/components/mate-audit/describe";
import { cn } from "@/lib/utils";
import { MateAvatar } from "./mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { FaceStack } from "./channel-face";

// Open a channel: first its name, what it is
// about (its purpose, which its mates read) and whether it is public, then
// who is in it. Who can be added is the directory's: the other people in
// the org, and the mates the person can reach. Or join one of the org's
// public channels, from the first step. (Direct channels are opened by
// mates, from their 1:1 chat.)

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message.replace(/^.*Error: /, "").replace(/\s*Called by client$/, "") : fallback;
}

/** A field in these dialogs: one quiet line when focused, never a heavy ring. */
const FIELD = "h-10 rounded-xl shadow-none focus-visible:border-casuro-dark/40 focus-visible:ring-0";

const CTA = "rounded-full bg-casuro-dark px-5 text-casuro-dark-foreground hover:bg-casuro-dark/90";

export function NewChannelDialog({
  organizationId,
  open,
  onOpenChange,
}: {
  organizationId: Id<"organizations">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // The form unmounts with the dialog, so it opens empty every time.
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <NewChannelForm organizationId={organizationId} onOpenChange={onOpenChange} />}
    </Dialog>
  );
}

type Step = "details" | "members" | "browse";


function NewChannelForm({ organizationId, onOpenChange }: { organizationId: Id<"organizations">; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const create = useMutation(api.mates.channels.create);
  const [step, setStep] = useState<Step>("details");
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [withMates, setWithMates] = useState(true);
  const [saving, setSaving] = useState(false);
  const toggle = (id: string) => setPicked((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all, id]));
  const named = channelSlug(name).length > 0;

  const submit = async () => {
    if (!named || saving) return;
    setSaving(true);
    try {
      const result = await create({
        organizationId,
        type: isPublic ? "public" : "private",
        name: channelSlug(name),
        ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
        members: picked,
        withMates,
      });
      if (!result.ok) {
        toast.error(result.reason);
        return;
      }
      onOpenChange(false);
      router.push(`/mates/channels/${result.channelId}`);
    } catch (e) {
      toast.error(message(e, "Could not open the channel"));
    } finally {
      setSaving(false);
    }
  };

  const heading =
    step === "details"
      ? { title: "Create a channel", sub: "A place for people and mates to work on one thing" }
      : step === "members"
        ? { title: "Who's in it?", sub: "Add people and your mates now, or invite them later" }
        : { title: "Public channels", sub: "Join one anyone in your org can see" };

  // One dialog for every step: only what is inside it changes, and it
  // resizes smoothly, so moving between steps never flashes.
  return (
    <DialogContent
      className="gap-5 rounded-3xl p-6 sm:max-w-sm"
      onInteractOutside={(e) => saving && e.preventDefault()}
      onEscapeKeyDown={(e) => saving && e.preventDefault()}
    >
      <DialogHeader className="items-center space-y-1 text-center sm:text-center">
        <DialogTitle className="text-xl font-semibold tracking-tight">{heading.title}</DialogTitle>
        <DialogDescription className="sr-only">{heading.sub}</DialogDescription>
        {step !== "browse" && (
          <span aria-label={`Step ${step === "details" ? 1 : 2} of 2`} className="flex gap-1.5 pt-1.5">
            {(["details", "members"] as const).map((s) => (
              <span key={s} className={cn("size-1.5 rounded-full transition-colors", s === step ? "bg-casuro-dark" : "bg-casuro-dark/20")} />
            ))}
          </span>
        )}
      </DialogHeader>

      <AutoHeight>
        {step === "browse" ? (
          <PublicChannels organizationId={organizationId} onOpenChange={onOpenChange} />
        ) : (
          <div>
            <div className="min-w-0">
              {step === "details" ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="channel-name" className="sr-only">
                      Name
                    </Label>
                    <div className="relative">
                      <Input
                        id="channel-name"
                        value={name}
                        onChange={(e) => setName(channelSlug(e.target.value, true))}
                        onKeyDown={(e) => e.key === "Enter" && named && setStep("members")}
                        placeholder="channel-name"
                        maxLength={80}
                        autoFocus
                        className={FIELD}
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="channel-purpose" className="sr-only">
                      Description
                    </Label>
                    <Textarea
                      id="channel-purpose"
                      value={purpose}
                      onChange={(e) => setPurpose(e.target.value)}
                      placeholder="What it's about (optional)"
                      rows={2}
                      maxLength={1000}
                      className="min-h-16 resize-none rounded-xl text-sm leading-relaxed shadow-none focus-visible:border-casuro-dark/40 focus-visible:ring-0"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div role="radiogroup" aria-label="Visibility" className="grid grid-cols-2 gap-1 rounded-xl bg-casuro-muted p-1">
                      {[
                        { pub: false, title: "Private", Icon: LockSimple },
                        { pub: true, title: "Public", Icon: Globe },
                      ].map(({ pub, title, Icon }) => (
                        <button
                          key={title}
                          type="button"
                          role="radio"
                          aria-checked={isPublic === pub}
                          onClick={() => setIsPublic(pub)}
                          className={cn(
                            "flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-sm font-medium transition-colors",
                            isPublic === pub ? "bg-background text-casuro-dark shadow-sm" : "text-muted-foreground hover:text-casuro-dark",
                          )}
                        >
                          <Icon className="size-4" />
                          {title}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <MemberPicker organizationId={organizationId} picked={picked} onToggle={toggle} withMates={withMates} onWithMates={setWithMates} you />
              )}
            </div>
          </div>
        )}
      </AutoHeight>

      <div className="grid grid-cols-2 gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={() => (step === "details" ? onOpenChange(false) : setStep("details"))}
          className="h-10 rounded-full text-sm shadow-none"
        >
          {step === "details" ? "Cancel" : "Back"}
        </Button>
        {step === "details" ? (
          <Button type="button" disabled={!named} onClick={() => setStep("members")} className={cn(CTA, "h-10 text-sm")}>
            Next
          </Button>
        ) : step === "members" ? (
          <Button type="button" disabled={saving} onClick={() => void submit()} className={cn(CTA, "h-10 text-sm")}>
            {saving ? "Creating…" : picked.length ? `Create (${picked.length})` : "Create"}
          </Button>
        ) : (
          <span />
        )}
      </div>
      {step === "details" && (
        <button
          type="button"
          onClick={() => setStep("browse")}
          className="-mt-2 cursor-pointer justify-self-center text-xs text-muted-foreground transition-colors hover:text-casuro-dark"
        >
          or join a public channel
        </button>
      )}
    </DialogContent>
  );
}

/** The org's public channels, to open one you are in or join one you are not. */
function PublicChannels({ organizationId, onOpenChange }: { organizationId: Id<"organizations">; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const channels = useQuery(api.mates.channels.list, { organizationId });
  const join = useMutation(api.mates.channels.join);
  const [joining, setJoining] = useState<string | null>(null);
  const publicOnes = (channels ?? []).filter((c) => c.type === "public");
  const go = (channelId: string) => {
    onOpenChange(false);
    router.push(`/mates/channels/${channelId}`);
  };
  const enter = async (channelId: Id<"mateChannels">) => {
    setJoining(channelId);
    try {
      await join({ channelId });
      go(channelId);
    } catch (e) {
      toast.error(message(e, "Could not join"));
    } finally {
      setJoining(null);
    }
  };
  return (
    <PickList>
      {channels === undefined && <p className="px-3 py-2 text-xs text-muted-foreground">Loading…</p>}
      {channels && publicOnes.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">None yet.</p>}
      <ul>
        {publicOnes.map((channel) => (
          <li key={channel._id} className="flex min-w-0 items-center gap-2.5 rounded-xl px-2 py-1.5">
            <span className="flex w-8 shrink-0 items-center justify-center">
              <FaceStack faces={channel.faces} />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-casuro-dark">{channelName(channel)}</span>
            {channel.member ? (
              <Button type="button" variant="outline" onClick={() => go(channel._id)} className="h-8 shrink-0 rounded-full px-3 text-xs shadow-none">
                Open
              </Button>
            ) : (
              <Button
                type="button"
                disabled={joining !== null}
                onClick={() => void enter(channel._id)}
                className="h-8 shrink-0 rounded-full bg-casuro-dark px-3 text-xs text-casuro-dark-foreground hover:bg-casuro-dark/90"
              >
                {joining === channel._id ? "Joining…" : "Join"}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </PickList>
  );
}

/**
 * Who can be added to a channel, in one searchable list. With "Include
 * their mate" on, it lists people only, and each comes with the mate that
 * takes their requests (whoever opens a channel too); off, the mates the
 * person can reach are listed as well, their own first, each with whose it is. `exclude` hides those already in; `you` puts
 * the person themselves on top, in already (a new channel).
 */
export function MemberPicker({
  organizationId,
  picked,
  onToggle,
  withMates,
  onWithMates,
  exclude,
  you,
}: {
  organizationId: Id<"organizations">;
  picked: string[];
  onToggle: (principalId: string) => void;
  withMates: boolean;
  onWithMates: (on: boolean) => void;
  exclude?: ReadonlySet<string>;
  you?: boolean;
}) {
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const people = useQuery(api.mates.directory.people, { organizationId });
  const mates = useQuery(api.mates.directory.mates, { organizationId });
  const mateIds = useMemo(() => new Set((mates ?? []).map((m) => m.principalId as string)), [mates]);

  // Turned on, the mates picked by hand come off: everyone brings theirs.
  const setWithMates = (on: boolean) => {
    if (on) for (const id of picked) if (mateIds.has(id)) onToggle(id);
    onWithMates(on);
  };

  type Row = { id: string; name: string; hint: string; face: React.ReactNode; order: number };
  const matches = (...fields: string[]) => !term || fields.some((f) => f.toLowerCase().includes(term));
  const rows: Row[] = [
    ...(mates ?? [])
      .filter((m) => !withMates && matches(m.name, m.ownerName))
      .map((m) => ({
        id: m.principalId as string,
        name: m.name,
        hint: m.yours ? "Your mate" : m.ownerName ? `${m.ownerName}'s mate` : "Mate",
        face: <MateAvatar name={m.name} shape={m.look.shape} avatar={avatarOf(m.look)} size={28} />,
        order: m.yours ? 0 : 1,
      })),
    ...(people ?? [])
      .filter((p) => matches(p.name, p.email))
      .map((p) => ({ id: p.principalId as string, name: p.name, hint: p.email, face: <Initials name={p.name} />, order: 1 })),
  ]
    .filter((row) => !exclude?.has(row.id))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const loading = people === undefined || mates === undefined;
  const showYou = !!you && matches("you");

  return (
    <div className="space-y-2">
      <div className="relative">
        <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label={withMates ? "Search people" : "Search people and mates"}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={withMates ? "Search people" : "Search people and mates"}
          className={cn(FIELD, "pl-9")}
        />
      </div>
      <label
        title="Each person comes with the mate that takes their requests"
        className="flex h-8 cursor-pointer items-center justify-between gap-3 px-1 text-[13px] text-casuro-dark"
      >
        Include their mate
        <Switch checked={withMates} onCheckedChange={setWithMates} aria-label="Include their mate" />
      </label>
      <PickList>
        {loading && <p className="px-3 py-2 text-xs text-muted-foreground">Loading…</p>}
        <ul>
          {showYou && !loading && <YouRow />}
          {rows.map((row) => (
            <PickRow key={row.id} picked={picked.includes(row.id)} onToggle={() => onToggle(row.id)} face={row.face} title={row.name} hint={row.hint} />
          ))}
        </ul>
        {!loading && rows.length === 0 && !showYou && (
          <p className="px-3 py-2 text-xs text-muted-foreground">{term ? "Nobody matches." : exclude ? "Everyone is already here." : "Nobody to add yet."}</p>
        )}
      </PickList>
    </div>
  );
}

function Initials({ name }: { name: string }) {
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-casuro-muted text-[10px] font-medium text-casuro-dark">
      {name
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase())
        .join("")}
    </span>
  );
}

/** Whoever opens a channel is in it: shown ticked, and not to be unticked. */
function YouRow() {
  const { user } = useUser();
  const name = user?.fullName || user?.primaryEmailAddress?.emailAddress || "You";
  return (
    <li className="flex w-full min-w-0 items-center gap-2.5 rounded-xl px-2 py-1.5">
      <span className="flex w-8 shrink-0 items-center justify-center">
        <Initials name={name} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-casuro-dark">{name}</span>
        <span className="block truncate text-[11px] text-muted-foreground">You</span>
      </span>
      <span aria-label="Already in" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-casuro-dark/30 text-casuro-dark-foreground">
        <Check className="size-3" weight="bold" />
      </span>
    </li>
  );
}

/**
 * Rename a channel or change what it is about, in the fields a new channel
 * is opened with. A direct channel's name is optional: without one it goes
 * by its members.
 */
export function EditChannelDialog({
  channel,
  open,
  onOpenChange,
}: {
  channel: { _id: Id<"mateChannels">; type: "public" | "private" | "direct"; name?: string | null; purpose?: string | null };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <EditChannelForm channel={channel} onOpenChange={onOpenChange} />}
    </Dialog>
  );
}

function EditChannelForm({
  channel,
  onOpenChange,
}: {
  channel: { _id: Id<"mateChannels">; type: "public" | "private" | "direct"; name?: string | null; purpose?: string | null };
  onOpenChange: (open: boolean) => void;
}) {
  const update = useMutation(api.mates.channels.update);
  const direct = channel.type === "direct";
  const [name, setName] = useState(channel.name ?? "");
  const [purpose, setPurpose] = useState(channel.purpose ?? "");
  const [saving, setSaving] = useState(false);
  const named = direct || channelSlug(name).length > 0;
  const changed = channelSlug(name) !== (channel.name ?? "") || purpose.trim() !== (channel.purpose ?? "");

  const save = async () => {
    if (!named || !changed || saving) return;
    setSaving(true);
    try {
      await update({ channelId: channel._id, name: channelSlug(name), purpose: purpose.trim() });
      onOpenChange(false);
    } catch (e) {
      toast.error(message(e, "Could not save"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogContent
      className="gap-5 rounded-3xl p-6 sm:max-w-sm"
      onInteractOutside={(e) => saving && e.preventDefault()}
      onEscapeKeyDown={(e) => saving && e.preventDefault()}
    >
      <DialogHeader className="items-center text-center sm:text-center">
        <DialogTitle className="text-xl font-semibold tracking-tight">Edit channel</DialogTitle>
      </DialogHeader>
      <div className="space-y-3">
        <div className="relative">
          <Input
            aria-label="Channel name"
            value={name}
            onChange={(e) => setName(channelSlug(e.target.value, true))}
            onKeyDown={(e) => e.key === "Enter" && void save()}
            placeholder={direct ? "channel-name (optional)" : "channel-name"}
            maxLength={80}
            autoFocus
            className={FIELD}
          />
        </div>
        <Textarea
          aria-label="What it is about"
          value={purpose}
          onChange={(e) => setPurpose(e.target.value)}
          placeholder="What it's about (optional)"
          rows={2}
          maxLength={1000}
          className="min-h-16 resize-none rounded-xl text-sm leading-relaxed shadow-none focus-visible:border-casuro-dark/40 focus-visible:ring-0"
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)} className="h-10 rounded-full text-sm shadow-none">
          Cancel
        </Button>
        <Button type="button" disabled={!named || !changed || saving} onClick={() => void save()} className={cn(CTA, "h-10 text-sm")}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </DialogContent>
  );
}

/**
 * Bring more people and mates into a channel (R2: users invite; a mate's
 * owner is added to watch). Each is invited in turn; one that cannot be
 * reached is named and the rest still go in.
 */
export function InviteDialog({
  organizationId,
  channelId,
  members,
  open,
  onOpenChange,
}: {
  organizationId: Id<"organizations">;
  channelId: Id<"mateChannels">;
  members: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const invite = useMutation(api.mates.channels.invite);
  const [picked, setPicked] = useState<string[]>([]);
  const [withMates, setWithMates] = useState(true);
  const [saving, setSaving] = useState(false);
  const toggle = (id: string) => setPicked((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all, id]));

  const submit = async () => {
    if (picked.length === 0 || saving) return;
    setSaving(true);
    let added = 0;
    try {
      for (const principalId of picked) {
        const result = await invite({ channelId, principalId, withMate: withMates });
        if (!result.ok) toast.error(result.reason);
        else added++;
      }
      if (added > 0) toast.success(added === 1 ? "Added to the channel" : `${added} added to the channel`);
      setPicked([]);
      onOpenChange(false);
    } catch (e) {
      toast.error(message(e, "Could not invite"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setPicked([]);
        onOpenChange(next);
      }}
    >
      <DialogContent
        className="gap-5 rounded-3xl p-6 sm:max-w-sm"
        onInteractOutside={(e) => saving && e.preventDefault()}
        onEscapeKeyDown={(e) => saving && e.preventDefault()}
      >
        <DialogHeader className="items-center text-center sm:text-center">
          <DialogTitle className="text-xl font-semibold tracking-tight">Invite</DialogTitle>
        </DialogHeader>
        <MemberPicker organizationId={organizationId} picked={picked} onToggle={toggle} withMates={withMates} onWithMates={setWithMates} exclude={members} />
        <div className="grid grid-cols-2 gap-3">
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)} className="h-10 rounded-full text-sm shadow-none">
            Cancel
          </Button>
          <Button type="button" disabled={picked.length === 0 || saving} onClick={() => void submit()} className={cn(CTA, "h-10 text-sm")}>
            {saving ? "Inviting…" : picked.length > 1 ? `Invite (${picked.length})` : "Invite"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The picker's scroll box. While more is below, the bottom fades out, so a
 * row cut at the edge reads as "scroll for more" rather than as clipped.
 */
function PickList({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const el = ref.current;
    if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  }, []);
  // Rows come and go with the search, so the list is measured as it resizes.
  useEffect(() => {
    if (!ref.current || !content.current) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(ref.current);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [measure]);
  return (
    <div className="relative overflow-hidden rounded-2xl border border-casuro-dark/10">
      <div ref={ref} onScroll={measure} className="h-[226px] overflow-y-auto p-1">
        <div ref={content}>{children}</div>
      </div>
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-background to-transparent transition-opacity",
          more ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}

function PickRow({
  picked,
  onToggle,
  face,
  title,
  hint,
}: {
  picked: boolean;
  onToggle: () => void;
  face: React.ReactNode;
  title: string;
  hint: string;
}) {
  return (
    <li>
      <button
        type="button"
        role="checkbox"
        aria-checked={picked}
        onClick={onToggle}
        className={cn(
          "flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors",
          picked ? "bg-casuro-muted" : "hover:bg-casuro-muted/60",
        )}
      >
        {/* One slot for a mate's face and a person's initials, so the names line up. */}
        <span className="flex w-8 shrink-0 items-center justify-center">{face}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-casuro-dark">{title}</span>
          <span className="block truncate text-[11px] text-muted-foreground">{hint}</span>
        </span>
        <span
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors",
            picked ? "border-casuro-dark bg-casuro-dark text-casuro-dark-foreground" : "border-casuro-dark/20",
          )}
        >
          {picked && <Check className="size-3" weight="bold" />}
        </span>
      </button>
    </li>
  );
}
