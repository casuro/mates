"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";
import { useAction } from "convex/react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import {
  ArrowLeft,
  ArrowsClockwise,
  CalendarCheck,
  Check,
  CircleNotch,
  CreditCard,
  EnvelopeSimple,
  PhoneCall,
  Receipt,
  WarningCircle,
} from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import type { PaymentCheck } from "../../../convex/mates/phoneActions";
import { PHONE_CREDITS_PER_MINUTE, PHONE_NUMBER_USD_MONTHLY, formatUsNumber, formatUsd, isAreaCode } from "../../../convex/lib/matePhone";
import { Button } from "@/components/ui/button";
import { formatCredits } from "@/lib/credit-kinds";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { MateAvatar } from "./mate-avatar";
import { avatarOf } from "@/lib/own-avatar";

// Getting a mate a number, on the phone's own screen:
// can the card be charged, the price agreed to,
// then the number picked and bought. No number is shown before the first
// two, and nothing is bought before the money has cleared (the server
// holds to both; this only walks the owner through them).

type Available = Awaited<ReturnType<ReturnType<typeof useAction<typeof api.mates.phoneActions.search>>>>[number];
type Ready = Extract<PaymentCheck, { status: "ready" }>;

type Step =
  | { name: "intro" }
  | { name: "checking" }
  | { name: "no-card"; canAddCard: boolean }
  | { name: "ineligible"; reason: string }
  | { name: "terms"; check: Ready }
  | { name: "pick"; check: Ready }
  | { name: "buying"; check: Ready; phoneNumber: string }
  | { name: "failed"; check: Ready; message: string };

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message.replace(/^.*Error: /, "") : fallback);

const day = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The flow's main action: Casuro's dark, as every primary button in the app. */
const CTA = "h-11 w-full rounded-full bg-casuro-dark text-[15px] text-casuro-dark-foreground hover:bg-casuro-dark/90";

/** Telnyx sends towns in capitals: "SAN RAFAEL" reads as "San Rafael". */
const titleCase = (text: string) => text.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());

const per = (interval: "monthly" | "yearly") => (interval === "yearly" ? "year" : "month");

/** The Phone tab before the mate has a number. `resume` reopens it past the intro, back from adding a card. */
export function GetNumber({
  mate,
  upgradeUrl,
  eligible,
  ineligibleReason,
  note,
  resume,
  onResumed,
}: {
  mate: Doc<"mates">;
  upgradeUrl: string | null;
  eligible: boolean;
  ineligibleReason: string | null;
  /** A line under the intro, such as why the last request was declined. */
  note: string | null;
  resume: boolean;
  onResumed: () => void;
}) {
  const paymentCheck = useAction(api.mates.phoneActions.paymentCheck);
  const [step, setStep] = useState<Step>({ name: "intro" });
  // Forward or back, for which way the screens slide.
  const [direction, setDirection] = useState(1);

  const go = (next: Step, dir = 1) => {
    setDirection(dir);
    setStep(next);
  };

  const check = async () => {
    go({ name: "checking" });
    try {
      const result = await paymentCheck({ mateId: mate._id });
      if (result.status === "ready") go({ name: "terms", check: result });
      else if (result.status === "no-card") go({ name: "no-card", canAddCard: result.canAddCard });
      else go({ name: "ineligible", reason: result.reason });
    } catch (e) {
      toast.error(errorText(e, "Could not check billing"));
      go({ name: "intro" }, -1);
    }
  };

  const resumed = useRef(false);
  useEffect(() => {
    if (!resume || resumed.current) return;
    resumed.current = true;
    onResumed();
    void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on the way back from Stripe
  }, [resume]);

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.div
          key={step.name}
          custom={direction}
          variants={{
            enter: (d: number) => ({ x: d > 0 ? 48 : -48, opacity: 0 }),
            center: { x: 0, opacity: 1 },
            exit: (d: number) => ({ x: d > 0 ? -48 : 48, opacity: 0 }),
          }}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ type: "spring", stiffness: 420, damping: 38 }}
          className="flex min-h-0 flex-1 flex-col"
        >
          {step.name === "intro" && (
            <Intro mate={mate} eligible={eligible} upgradeUrl={upgradeUrl} reason={ineligibleReason} note={note} onStart={() => void check()} />
          )}
          {step.name === "checking" && <Working label="Checking billing" />}
          {step.name === "no-card" && <NoCard mateId={mate._id} canAddCard={step.canAddCard} onBack={() => go({ name: "intro" }, -1)} />}
          {step.name === "ineligible" && (
            <Notice icon={WarningCircle} title="Not on this plan yet" body={step.reason} onBack={() => go({ name: "intro" }, -1)} />
          )}
          {step.name === "terms" && (
            <Terms
              check={step.check}
              onAgree={() => go({ name: "pick", check: step.check })}
              onBack={() => go({ name: "intro" }, -1)}
            />
          )}
          {step.name === "pick" && (
            <Pick
              mateId={mate._id}
              check={step.check}
              onBack={() => go({ name: "terms", check: step.check }, -1)}
              onBuying={(phoneNumber) => go({ name: "buying", check: step.check, phoneNumber })}
              onFailed={(message) => go({ name: "failed", check: step.check, message })}
              onRequested={() => go({ name: "intro" })}
            />
          )}
          {step.name === "buying" && <Buying card={step.check.card} phoneNumber={step.phoneNumber} />}
          {step.name === "failed" && (
            <Failed
              mateId={mate._id}
              message={step.message}
              canAddCard={upgradeUrl !== null}
              onRetry={() => go({ name: "pick", check: step.check }, -1)}
            />
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** A screen of the flow: content up top, actions at the bottom, like a phone's own setup. */
function Screen({ onBack, children, actions }: { onBack?: () => void; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col pt-3">
      <div className="h-8 shrink-0">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="-ml-1 inline-flex cursor-pointer items-center gap-1 rounded-full px-1.5 py-1 text-[13px] font-medium text-muted-foreground hover:text-casuro-dark"
          >
            <ArrowLeft weight="bold" className="size-3.5" />
            Back
          </button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      {actions && <div className="mt-4 mb-6 shrink-0 space-y-2">{actions}</div>}
    </div>
  );
}

function Intro({
  mate,
  eligible,
  upgradeUrl,
  reason,
  note,
  onStart,
}: {
  mate: Doc<"mates">;
  eligible: boolean;
  upgradeUrl: string | null;
  reason: string | null;
  note: string | null;
  onStart: () => void;
}) {
  return (
    <Screen
      actions={
        eligible ? (
          <Button className={CTA} onClick={onStart}>
            Get a number
          </Button>
        ) : upgradeUrl ? (
          <Button asChild className={CTA}>
            <Link href={upgradeUrl}>Upgrade to get a number</Link>
          </Button>
        ) : (
          <p className="text-center text-xs text-muted-foreground">{reason ?? "Ask an admin to upgrade the plan."}</p>
        )
      }
    >
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <MateAvatar name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} size={84} portrait="phone" />
        <h3 className="mt-5 text-xl font-semibold tracking-tight text-casuro-dark">A number for {mate.name}</h3>
        <p className="mt-1.5 max-w-[15rem] text-[13px] leading-relaxed text-muted-foreground">
          It answers calls, takes messages, and does what you ask.
        </p>
        {PHONE_NUMBER_USD_MONTHLY > 0 && (
          <div className="mt-5 flex items-center gap-2">
            <Chip>${PHONE_NUMBER_USD_MONTHLY.toFixed(2)} / month</Chip>
            <Chip>{formatCredits(PHONE_CREDITS_PER_MINUTE)} credits / min</Chip>
          </div>
        )}
        <p className="mt-3 text-[11px] text-muted-foreground/80">US numbers. Voice only.</p>
        {note && <p className="mt-4 max-w-[15rem] text-xs leading-relaxed text-destructive">{note}</p>}
      </div>
    </Screen>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded-full bg-casuro-muted px-3 py-1 text-xs font-medium text-casuro-dark tabular-nums">{children}</span>;
}

/** An icon in a soft circle, the head of a screen. */
function Badge({ icon: Icon, tone = "default" }: { icon: PhosphorIcon; tone?: "default" | "good" | "bad" }) {
  return (
    <span
      className={cn(
        "flex size-14 items-center justify-center rounded-full",
        tone === "good" ? "bg-casuro-green/12 text-casuro-green" : tone === "bad" ? "bg-destructive/10 text-destructive" : "bg-casuro-muted text-casuro-dark",
      )}
    >
      <Icon weight="duotone" className="size-7" />
    </span>
  );
}

function Notice({
  icon,
  tone,
  title,
  body,
  onBack,
  actions,
}: {
  icon: PhosphorIcon;
  tone?: "default" | "good" | "bad";
  title: string;
  body: string;
  onBack?: () => void;
  actions?: ReactNode;
}) {
  return (
    <Screen onBack={onBack} actions={actions}>
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <Badge icon={icon} tone={tone} />
        <h3 className="mt-4 text-lg font-semibold tracking-tight text-casuro-dark">{title}</h3>
        <p className="mt-1.5 max-w-[15rem] text-[13px] leading-relaxed text-muted-foreground">{body}</p>
      </div>
    </Screen>
  );
}

function Working({ label }: { label: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
      <CircleNotch className="size-7 animate-spin text-casuro-dark/50" />
      <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
    </div>
  );
}

/** Off to Stripe to add a card; it comes back to this tab (phoneActions.ts cardSetupSession). */
function useAddCard(mateId: Id<"mates">) {
  const cardSetupSession = useAction(api.mates.phoneActions.cardSetupSession);
  const [busy, setBusy] = useState(false);
  const addCard = async () => {
    setBusy(true);
    try {
      const { url } = await cardSetupSession({ mateId });
      window.location.href = url;
    } catch (e) {
      toast.error(errorText(e, "Could not open Stripe"));
      setBusy(false);
    }
  };
  return { addCard, busy };
}

function NoCard({ mateId, canAddCard, onBack }: { mateId: Id<"mates">; canAddCard: boolean; onBack: () => void }) {
  const { addCard, busy } = useAddCard(mateId);
  const askAdmin = useAction(api.mates.phoneActions.askAdminForCard);
  const [asked, setAsked] = useState<"sent" | "already" | null>(null);
  const [asking, setAsking] = useState(false);

  if (canAddCard) {
    return (
      <Notice
        icon={CreditCard}
        title="Add a card first"
        body="The number is billed to it. You'll come right back here."
        onBack={onBack}
        actions={
          <Button className={CTA} disabled={busy} onClick={() => void addCard()}>
            {busy ? <CircleNotch className="size-4 animate-spin" /> : "Add a card"}
          </Button>
        }
      />
    );
  }
  if (asked) {
    return (
      <Notice
        icon={EnvelopeSimple}
        tone="good"
        title={asked === "sent" ? "Your admin was asked" : "Already asked today"}
        body="Once a card is on file, come back here to pick a number."
        onBack={onBack}
      />
    );
  }
  return (
    <Notice
      icon={CreditCard}
      title="No card on file yet"
      body="An admin needs to add one before a number can be billed."
      onBack={onBack}
      actions={
        <Button
          className={CTA}
          disabled={asking}
          onClick={() => {
            setAsking(true);
            askAdmin({ mateId })
              .then(({ sent }) => setAsked(sent ? "sent" : "already"))
              .catch((e) => toast.error(errorText(e, "Could not ask your admin")))
              .finally(() => setAsking(false));
          }}
        >
          {asking ? <CircleNotch className="size-4 animate-spin" /> : "Ask my admin"}
        </Button>
      }
    />
  );
}

/** The agreement: the price, what is charged today and to which card, then one button. */
function Terms({ check, onAgree, onBack }: { check: Ready; onAgree: () => void; onBack: () => void }) {
  const rows: { icon: PhosphorIcon; label: string; value: string }[] = [
    ...(check.card ? [{ icon: CreditCard, label: "Card", value: check.card }] : []),
    {
      icon: CalendarCheck,
      label: "Today",
      value: check.needsApproval ? "Prorated on approval" : check.todayCents !== null ? formatUsd(check.todayCents) : check.card ? "Prorated" : "With your plan",
    },
    // Already pending on the plan and taken by the same charge, so the
    // total is never a surprise.
    ...(check.alsoDueCents ? [{ icon: Receipt, label: "Also due", value: formatUsd(check.alsoDueCents) }] : []),
    ...(check.renewsAt ? [{ icon: ArrowsClockwise, label: "Renews", value: day(check.renewsAt) }] : []),
    ...(PHONE_CREDITS_PER_MINUTE > 0 ? [{ icon: PhoneCall, label: "Calls", value: `${formatCredits(PHONE_CREDITS_PER_MINUTE)} credits / min` }] : []),
  ];
  return (
    <Screen
      onBack={onBack}
      actions={
        <>
          <Button className={CTA} onClick={onAgree}>
            {check.needsApproval ? "Agree and request" : "Agree and pick a number"}
          </Button>
          <p className="text-center text-[11px] text-muted-foreground/80">
            {check.needsApproval ? "Your admin approves before anything is charged." : "Switch it off any time."}
          </p>
        </>
      }
    >
      <div className="flex flex-1 flex-col justify-center">
        <p className="text-center text-[13px] font-medium text-muted-foreground">Your number</p>
        <p className="mt-1 text-center text-casuro-dark">
          <span className="text-[40px] leading-none font-semibold tracking-tight tabular-nums">{formatUsd(check.priceCents)}</span>
          <span className="ml-1 text-sm text-muted-foreground">/ {per(check.interval)}</span>
        </p>
        <ul className="mt-6 divide-y divide-casuro-dark/8 rounded-2xl bg-casuro-muted/60">
          {rows.map((row) => (
            <li key={row.label} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
              <row.icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{row.label}</span>
              <span className="ml-auto font-medium text-casuro-dark tabular-nums">{row.value}</span>
            </li>
          ))}
        </ul>
      </div>
    </Screen>
  );
}

/** The area code, the numbers in it, one picked, one button that names it. */
function Pick({
  mateId,
  check,
  onBack,
  onBuying,
  onFailed,
  onRequested,
}: {
  mateId: Id<"mates">;
  check: Ready;
  onBack: () => void;
  onBuying: (phoneNumber: string) => void;
  onFailed: (message: string) => void;
  onRequested: () => void;
}) {
  const search = useAction(api.mates.phoneActions.search);
  const request = useAction(api.mates.phoneActions.request);
  const [areaCode, setAreaCode] = useState("");
  const [found, setFound] = useState<Available[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const find = async (code: string) => {
    if (!isAreaCode(code)) return;
    setSearching(true);
    setChosen(null);
    try {
      setFound(await search({ mateId, areaCode: code }));
    } catch (e) {
      toast.error(errorText(e, "Could not search"));
    } finally {
      setSearching(false);
    }
  };

  const get = async () => {
    if (!chosen) return;
    if (check.needsApproval) setSending(true);
    else onBuying(chosen);
    try {
      const result = await request({ mateId, phoneNumber: chosen, areaCode, agreed: true });
      if (result.status === "pending") {
        toast.success("Sent to your admin");
        onRequested();
      } else if (result.substituted) {
        toast.success(`That one was just taken, so you got ${formatUsNumber(result.phoneNumber)}`);
      }
      // Bought: the tab shows the number as soon as Convex has it.
    } catch (e) {
      onFailed(errorText(e, "Could not get that number"));
    } finally {
      setSending(false);
    }
  };

  return (
    <Screen
      onBack={onBack}
      actions={
        <Button className={cn(CTA, "tabular-nums")} disabled={!chosen || sending} onClick={() => void get()}>
          {sending ? (
            <CircleNotch className="size-4 animate-spin" />
          ) : chosen ? (
            `${check.needsApproval ? "Request" : "Get"} ${formatUsNumber(chosen)}`
          ) : (
            "Pick a number"
          )}
        </Button>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <p className="text-center text-[13px] font-medium text-muted-foreground">Area code</p>
        <div className="mt-2 flex justify-center">
          <InputOTP
            maxLength={3}
            value={areaCode}
            onChange={(value) => setAreaCode(value.replace(/\D/g, ""))}
            onComplete={(value) => void find(value)}
            inputMode="numeric"
            pattern="^[0-9]*$"
            autoFocus
          >
            <InputOTPGroup>
              {[0, 1, 2].map((i) => (
                <InputOTPSlot key={i} index={i} className="size-11 text-lg" />
              ))}
            </InputOTPGroup>
          </InputOTP>
        </div>
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
          {searching ? (
            <div className="space-y-1.5">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-xl bg-casuro-muted" />
              ))}
            </div>
          ) : found === null ? (
            <p className="pt-4 text-center text-xs text-muted-foreground">Try 415, 212 or your own.</p>
          ) : found.length === 0 ? (
            <p className="pt-4 text-center text-xs text-muted-foreground">Nothing in {areaCode} right now. Try another.</p>
          ) : (
            <ul className="space-y-1.5" role="radiogroup" aria-label="Numbers">
              {found.map((n) => {
                const on = chosen === n.phoneNumber;
                return (
                  <li key={n.phoneNumber}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setChosen(n.phoneNumber)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors",
                        on ? "border-casuro-dark bg-casuro-dark/[0.03]" : "border-transparent bg-casuro-muted/60 hover:bg-casuro-muted",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] font-medium text-casuro-dark tabular-nums">{formatUsNumber(n.phoneNumber)}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {[n.locality && titleCase(n.locality), n.region].filter(Boolean).join(", ")}
                          {n.nearby && " · nearby"}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                          on ? "border-casuro-dark bg-casuro-dark text-casuro-dark-foreground" : "border-casuro-dark/20",
                        )}
                      >
                        {on && <Check weight="bold" className="size-3" />}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Screen>
  );
}

/** While the card is charged and the number bought: what is happening, in two beats. */
function Buying({ card, phoneNumber }: { card: string | null; phoneNumber: string }) {
  const [second, setSecond] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSecond(true), 2500);
    return () => clearTimeout(id);
  }, []);
  return (
    <div className="flex flex-1 flex-col items-center justify-center text-center">
      <CircleNotch className="size-7 animate-spin text-casuro-dark/50" />
      <p className="mt-4 text-[22px] font-semibold tracking-tight text-casuro-dark tabular-nums">{formatUsNumber(phoneNumber)}</p>
      <p className="mt-1.5 text-[13px] text-muted-foreground">
        {second || !card ? "Setting up the number" : `Charging ${card}`}
      </p>
    </div>
  );
}

function Failed({
  mateId,
  message,
  canAddCard,
  onRetry,
}: {
  mateId: Id<"mates">;
  message: string;
  canAddCard: boolean;
  onRetry: () => void;
}) {
  const { addCard, busy } = useAddCard(mateId);
  const declined = /declined|card on file/i.test(message);
  return (
    <Notice
      icon={WarningCircle}
      tone="bad"
      title={declined ? "The card didn't go through" : "That didn't work"}
      body={message}
      actions={
        <>
          {declined && canAddCard && (
            <Button className={CTA} disabled={busy} onClick={() => void addCard()}>
              {busy ? <CircleNotch className="size-4 animate-spin" /> : "Use another card"}
            </Button>
          )}
          <Button
            variant={declined && canAddCard ? "ghost" : "default"}
            className={declined && canAddCard ? "h-11 w-full rounded-full text-[15px]" : CTA}
            onClick={onRetry}
          >
            Try again
          </Button>
        </>
      }
    />
  );
}
