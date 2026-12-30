"use client";

import { CALL_OUTCOMES, callLength } from "@/lib/mate-chat/phone";
import { useEffect, useState, type ReactNode } from "react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";
import { useAction, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import {
  ArrowsClockwise,
  CaretRight,
  Check,
  CircleNotch,
  Copy,
  Password,
  PhoneIncoming,
  PhoneOutgoing,
  PhoneX,
  SealCheck,
} from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { formatUsNumber, isPin } from "../../../convex/lib/matePhone";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { cn } from "@/lib/utils";
import { MateAvatar } from "./mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { GetNumber } from "./phone-setup";
import { IPhone17Pro } from "@/components/ui/apple-iphone-17-pro";

// The mate's phone line, drawn as the phone it is:
// a contact card for the mate's number with the owner's controls as the
// round buttons a phone puts under a contact, and the calls as Recents.
// Switch a number on, prove which phone is the owner's, set the PIN, read
// the calls. Buying and releasing go through actions that talk to Telnyx and
// Stripe; everything shown here is what Convex knows (mates/phone.ts).

type Line = NonNullable<NonNullable<ReturnType<typeof useQuery<typeof api.mates.phone.line>>>["line"]>;

/** Said wherever a number is offered or shown: Telnyx carries voice, and SMS is not set up. */
const VOICE_ONLY_NOTE = "United States numbers support voice calls only. SMS is unavailable.";

const errorText = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message.replace(/^.*Error: /, "") : fallback;

function describeWhen(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `today at ${time}`;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} at ${time}`;
}

export function MatePhone({ mate }: { mate: Doc<"mates"> }) {
  const state = useQuery(api.mates.phone.line, { mateId: mate._id });
  const calls = useQuery(api.mates.phone.calls, { mateId: mate._id, limit: 20 });
  const request = useQuery(api.mates.phoneRequests.forMate, { mateId: mate._id });
  const cancelRequest = useMutation(api.mates.phoneRequests.cancel);
  const waiting = request?.status === "pending" ? request : null;
  const declined = request?.status === "declined" ? request : null;
  const confirmCardSetup = useAction(api.mates.phoneActions.confirmCardSetup);
  const [resume, setResume] = useState(false);

  // Back from adding a card in Stripe: make it the one charged, then pick
  // up at the price (phone-setup.tsx). The webhook does the same if this
  // tab never came back.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get("session_id");
    if (params.get("phone") !== "card-added" || !sessionId) return;
    params.delete("phone");
    params.delete("session_id");
    window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
    confirmCardSetup({ mateId: mate._id, sessionId })
      .then(() => {
        toast.success("Card added");
        setResume(true);
      })
      .catch((e) => toast.error(errorText(e, "Could not add the card")));
  }, [confirmCardSetup, mate._id]);

  return (
    <PhoneFrame>
      {state === undefined && <div className="mt-10 h-40 animate-pulse rounded-3xl bg-casuro-muted" />}
      {state === null && <p className="px-1 pt-16 text-center text-sm text-muted-foreground">Phone numbers are not available here.</p>}
      {state && !state.line && !state.configured && (
        <p className="px-1 pt-16 text-center text-sm text-muted-foreground">Phone numbers are not switched on for this deployment yet.</p>
      )}
      {state && !state.line && state.configured &&
        (waiting ? (
          // Asked, not bought: nothing is charged until an admin approves.
          <div className="flex flex-1 flex-col items-center justify-center px-1 text-center">
            <MateAvatar name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} size={72} portrait="phone" />
            <h3 className="mt-5 text-lg font-semibold tracking-tight text-casuro-dark">Waiting for an admin</h3>
            <p className="mt-1.5 text-[22px] font-semibold tracking-tight text-casuro-dark tabular-nums">{formatUsNumber(waiting.phoneNumber)}</p>
            <p className="mt-1.5 text-[13px] text-muted-foreground">Nothing is charged until it&apos;s approved.</p>
            <button
              type="button"
              className="mt-6 cursor-pointer text-[13px] font-medium text-muted-foreground hover:text-casuro-dark"
              onClick={() => void cancelRequest({ requestId: waiting.id }).catch((e) => toast.error(errorText(e, "Could not cancel")))}
            >
              Cancel request
            </button>
          </div>
        ) : (
          <GetNumber
            mate={mate}
            eligible={state.eligibility.ok}
            upgradeUrl={state.upgradeUrl}
            ineligibleReason={state.eligibility.ok ? null : state.eligibility.reason}
            note={declined ? `Your admin declined ${formatUsNumber(declined.phoneNumber)}${declined.declineReason ? `: ${declined.declineReason}` : "."}` : null}
            resume={resume}
            onResumed={() => setResume(false)}
          />
        ))}
      {state?.line && (
        <>
          <ContactCard mate={mate} line={state.line} />
          <Recents calls={calls} phoneNumber={state.line.phoneNumber} />
          <p className="px-1 pb-3 text-center text-[11px] leading-relaxed text-muted-foreground">{VOICE_ONLY_NOTE}</p>
        </>
      )}
    </PhoneFrame>
  );
}

/**
 * The phone the line is drawn in: an iPhone 17 Pro (ui/apple-iphone-17-pro)
 * with the live time in its status bar and the screen scrolling inside.
 */
function PhoneFrame({ children }: { children: ReactNode }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  const time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M$/, "");

  return (
    // Sized by its width, the height following from the phone's own
    // proportions: sized by height, a long line in Recents could stretch it
    // into a tablet. As wide as a phone, never wider than the panel, and
    // short enough to fit the screen under the header and the tab row.
    <IPhone17Pro
      time={time}
      className="mx-auto w-[256px] max-w-full shrink-0 md:w-[min(340px,calc((100dvh-10rem)*71.5/149.6))]"
      screenClassName="px-5 pb-6"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-2xl">{children}</div>
    </IPhone17Pro>
  );
}

function RoundAction({
  icon: Icon,
  label,
  onClick,
  active,
  tone = "default",
}: {
  icon: PhosphorIcon;
  label: string;
  onClick: () => void;
  active?: boolean;
  tone?: "default" | "danger";
}) {
  return (
    <button type="button" onClick={onClick} className="group flex w-16 cursor-pointer flex-col items-center gap-1.5">
      <span
        className={cn(
          "flex size-12 items-center justify-center rounded-full transition-colors",
          tone === "danger"
            ? "bg-destructive/10 text-destructive group-hover:bg-destructive/15"
            : active
              ? "bg-casuro-green/15 text-casuro-green group-hover:bg-casuro-green/20"
              : "bg-casuro-muted text-casuro-dark group-hover:bg-casuro-muted/70"
        )}
      >
        <Icon weight={active ? "fill" : "regular"} className="size-5" />
      </span>
      <span className="text-[11px] leading-tight text-muted-foreground">{label}</span>
    </button>
  );
}

function ContactCard({ mate, line }: { mate: Doc<"mates">; line: Line }) {
  const disable = useAction(api.mates.phoneActions.disable);
  const forget = useMutation(api.mates.phone.forgetOwnerPhone);
  const clearPin = useMutation(api.mates.phone.clearPin);
  const [copied, setCopied] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [offOpen, setOffOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const mateId = mate._id;
  const live = line.status === "active";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line.phoneNumber);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy the number");
    }
  };

  const switchOff = async () => {
    setBusy(true);
    try {
      const { releaseAt } = await disable({ mateId });
      toast.success(`${mate.name} keeps answering until ${new Date(releaseAt).toLocaleDateString("en-US", { month: "long", day: "numeric" })}`);
      setOffOpen(false);
    } catch (e) {
      toast.error(errorText(e, "Could not switch the number off"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pt-5">
      <div className="flex flex-col items-center text-center">
        <MateAvatar name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} size={76} portrait="phone" />
        <p className="mt-3 text-[13px] font-medium text-muted-foreground">{mate.name}</p>
        <p className="mt-0.5 text-[26px] leading-tight font-semibold tracking-tight text-casuro-dark tabular-nums">
          {formatUsNumber(line.phoneNumber)}
        </p>
        <span
          className={cn(
            "mt-2 inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
            live ? "bg-casuro-green/10 text-casuro-green" : "bg-casuro-muted text-muted-foreground"
          )}
        >
          <span className={cn("size-1.5 rounded-full", live ? "bg-casuro-green" : "bg-muted-foreground/60")} />
          {live ? "Answering" : line.status === "provisioning" ? "Being set up" : `Answering until ${line.releaseAt ? describeWhen(line.releaseAt) : "the period ends"}`}
        </span>
      </div>

      <div className="mt-5 flex justify-center gap-2">
        <RoundAction icon={copied ? Check : Copy} label={copied ? "Copied" : "Copy"} onClick={() => void copy()} />
        {live && (
          <>
            <RoundAction
              icon={SealCheck}
              label={line.ownerCallerNumber ? "Verified" : "Verify"}
              active={Boolean(line.ownerCallerNumber)}
              onClick={() => (line.ownerCallerNumber ? undefined : setVerifyOpen(true))}
            />
            <RoundAction icon={Password} label={line.hasPin ? "PIN on" : "PIN"} active={line.hasPin} onClick={() => setPinOpen(true)} />
            <RoundAction icon={PhoneX} label="Switch off" tone="danger" onClick={() => setOffOpen(true)} />
          </>
        )}
      </div>

      {live && (
        <div className="mt-5 divide-y divide-border/60 rounded-2xl bg-casuro-muted text-[13px]">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="min-w-0 truncate text-muted-foreground">Your phone</span>
            {line.ownerCallerNumber ? (
              <span className="flex shrink-0 items-center gap-2">
                <span className="font-medium whitespace-nowrap text-casuro-dark tabular-nums">{formatUsNumber(line.ownerCallerNumber)}</span>
                <button type="button" className="cursor-pointer text-muted-foreground hover:text-casuro-dark" onClick={() => void forget({ mateId })}>
                  Forget
                </button>
              </span>
            ) : (
              <button type="button" className="cursor-pointer font-medium text-casuro-dark" onClick={() => setVerifyOpen(true)}>
                Not verified <CaretRight className="inline size-3" />
              </button>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-muted-foreground">PIN</span>
            {line.pinLockedUntil ? (
              <span className="text-destructive">Locked until {describeWhen(line.pinLockedUntil)}</span>
            ) : line.hasPin ? (
              <span className="flex items-center gap-2">
                <span className="font-medium text-casuro-dark">Once per call</span>
                <button type="button" className="cursor-pointer text-muted-foreground hover:text-casuro-dark" onClick={() => void clearPin({ mateId })}>
                  Remove
                </button>
              </span>
            ) : (
              <button type="button" className="cursor-pointer font-medium text-casuro-dark" onClick={() => setPinOpen(true)}>
                Off <CaretRight className="inline size-3" />
              </button>
            )}
          </div>
        </div>
      )}

      <VerifyDialog mateId={mateId} mateName={mate.name} line={line} open={verifyOpen} onOpenChange={setVerifyOpen} />
      <PinDialog mateId={mateId} open={pinOpen} onOpenChange={setPinOpen} />
      <Dialog open={offOpen} onOpenChange={setOffOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Switch {formatUsNumber(line.phoneNumber)} off?</DialogTitle>
            <DialogDescription>
              Billing stops now. {mate.name} keeps answering until the end of the period you paid for; after that the
              number goes back and cannot be recovered.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOffOpen(false)}>Keep it</Button>
            <Button variant="destructive" disabled={busy} onClick={() => void switchOff()}>
              {busy ? <CircleNotch className="size-4 animate-spin" /> : "Switch off"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function VerifyDialog({
  mateId,
  mateName,
  line,
  open,
  onOpenChange,
}: {
  mateId: Id<"mates">;
  mateName: string;
  line: Line;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const start = useMutation(api.mates.phone.startOwnerVerification);
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const issue = async () => {
    setBusy(true);
    try {
      setCode(await start({ mateId }));
    } catch (e) {
      toast.error(errorText(e, "Could not start verification"));
    } finally {
      setBusy(false);
    }
  };

  // The code is shown only while the line still has that verification open;
  // the call that matches it clears it, which is what closes this.
  const showing = code !== null && line.verifying;
  const verified = code !== null && !line.verifying && Boolean(line.ownerCallerNumber);
  useEffect(() => {
    if (!verified || !open) return;
    toast.success("Your phone is verified");
    onOpenChange(false);
  }, [verified, open, onOpenChange]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setCode(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Verify your phone</DialogTitle>
          <DialogDescription>
            Call {mateName} on {formatUsNumber(line.phoneNumber)} from your own phone and enter the code on your keypad. The number
            you call from becomes yours: {mateName} will know it is you.
          </DialogDescription>
        </DialogHeader>
        {showing ? (
          <div className="flex flex-col items-center gap-3 py-2">
            <p className="font-mono text-4xl tracking-[0.3em] text-foreground">{code.code}</p>
            <p className="text-xs text-muted-foreground">
              Good for ten minutes, three tries. This closes on its own once the call verifies you.
            </p>
            <button type="button" className="flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => void issue()} disabled={busy}>
              <ArrowsClockwise className="size-3.5" /> New code
            </button>
          </div>
        ) : (
          <DialogFooter>
            <Button disabled={busy} onClick={() => void issue()}>
              {busy ? <CircleNotch className="size-4 animate-spin" /> : "Show me a code"}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PinDialog({ mateId, open, onOpenChange }: { mateId: Id<"mates">; open: boolean; onOpenChange: (open: boolean) => void }) {
  const setPin = useMutation(api.mates.phone.setPin);
  const [pin, setPinValue] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!isPin(pin)) return;
    setBusy(true);
    try {
      await setPin({ mateId, pin });
      toast.success("PIN set");
      setPinValue("");
      onOpenChange(false);
    } catch (e) {
      toast.error(errorText(e, "Could not set the PIN"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setPinValue("");
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Your PIN</DialogTitle>
          <DialogDescription>
            Four digits you say on the phone before your mate acts on your accounts. Caller ID can be faked; this cannot.
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-center py-2">
          <InputOTP maxLength={4} value={pin} onChange={setPinValue} autoFocus>
            <InputOTPGroup>
              <InputOTPSlot index={0} />
              <InputOTPSlot index={1} />
              <InputOTPSlot index={2} />
              <InputOTPSlot index={3} />
            </InputOTPGroup>
          </InputOTP>
        </div>
        <DialogFooter>
          <Button disabled={!isPin(pin) || busy} onClick={() => void save()}>
            {busy ? <CircleNotch className="size-4 animate-spin" /> : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type CallRow = Omit<Doc<"matePhoneCalls">, "transcript"> & { transcriptLines: number };

function Recents({ calls, phoneNumber }: { calls: CallRow[] | undefined; phoneNumber: string }) {
  const [openId, setOpenId] = useState<Id<"matePhoneCalls"> | null>(null);
  return (
    <div className="pt-6 pb-4">
      <h4 className="mb-2 px-1 text-[13px] font-semibold text-casuro-dark">Recents</h4>
      {calls === undefined && <div className="h-24 animate-pulse rounded-2xl bg-casuro-muted" />}
      {calls && calls.length === 0 && (
        <p className="rounded-2xl bg-casuro-muted px-4 py-5 text-center text-[13px] leading-relaxed text-muted-foreground">
          No calls yet. Call {formatUsNumber(phoneNumber)} to try it.
        </p>
      )}
      {calls && calls.length > 0 && (
        <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl bg-casuro-muted">
          {calls.map((call) => {
            const open = openId === call._id;
            const onLine = !call.endedAt;
            const missed = call.outcome === "missed" || call.outcome === "dropped" || call.outcome === "failed";
            const Icon = call.direction === "inbound" ? PhoneIncoming : PhoneOutgoing;
            const who = call.role === "owner" ? "You" : call.otherParty === "anonymous" ? "Withheld" : formatUsNumber(call.otherParty);
            return (
              <li key={call._id}>
                <button
                  type="button"
                  className={cn("flex w-full items-center gap-3 px-3.5 py-2.5 text-left", call.transcriptLines > 0 ? "cursor-pointer hover:bg-black/[0.03]" : "cursor-default")}
                  onClick={() => call.transcriptLines > 0 && setOpenId(open ? null : call._id)}
                >
                  <Icon
                    weight="fill"
                    className={cn("size-4 shrink-0", onLine ? "text-casuro-green" : missed ? "text-destructive/80" : "text-muted-foreground")}
                  />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-[14px] leading-snug font-medium", missed ? "text-destructive" : "text-casuro-dark")}>{who}</span>
                    <span className="block truncate text-[12px] text-muted-foreground">
                      {onLine ? (
                        <span className="text-casuro-green">On the line</span>
                      ) : (
                        <>
                          {CALL_OUTCOMES[call.outcome ?? ""] ?? call.outcome}
                          {call.seconds ? ` · ${callLength(call.seconds)}` : ""}
                          {call.summary ? ` · ${call.summary}` : ""}
                          {/* The mate hears of a call from a report Convex retries (convex/mates/phone.ts deliverReport). */}
                          {call.reportState === "failed"
                            ? " · Not passed to the mate"
                            : call.reportState === "pending" && (call.reportAttempts ?? 0) > 0
                              ? " · Not reported yet"
                              : ""}
                        </>
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">{describeShort(call.startedAt)}</span>
                </button>
                {open && <Transcript callId={call._id} />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** "9:40 AM" today, "Yesterday", or "Oct 24", as a phone's Recents say it. */
function describeShort(at: number): string {
  const d = new Date(at);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function Transcript({ callId }: { callId: Id<"matePhoneCalls"> }) {
  const call = useQuery(api.mates.phone.call, { callId });
  if (call === undefined) return <div className="mx-3.5 mb-3 h-8 animate-pulse rounded-lg bg-background/70" />;
  if (!call?.transcript?.length) return null;
  return (
    <ol className="mx-3 mb-3 space-y-1.5">
      {call.transcript.map((line, i) => (
        <li key={i} className={cn("flex", line.speaker === "mate" ? "justify-start" : "justify-end")}>
          <span
            className={cn(
              "max-w-[85%] rounded-2xl px-3 py-1.5 text-[12.5px] leading-snug",
              line.speaker === "mate" ? "bg-background text-casuro-dark" : "bg-casuro-dark text-casuro-dark-foreground"
            )}
          >
            {line.text}
          </span>
        </li>
      ))}
    </ol>
  );
}
