import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Portrait } from "../Avatar";
import { useScene } from "../first/scene";
import { ArrowLeft, Card, Check, ChevronRight, CircleAlert, Copy, Loader, Mail, PhoneIncoming, PhoneOff, PhoneOutgoing, Pin, Refresh, Verified, type Icon } from "../icons";
import { Button, Confirm, Dialog, IconButton, inputClass } from "../kit";
import { attempt, clock, cn, complain, errorText } from "../lib";
import { useMate } from "../panes";
import { SignInHere, useEnded } from "./ended";
import { PhoneFrame } from "./PhoneFrame";
import type { Mate, Phone, PhoneApi, PhoneCall, PhoneCheck, PhoneLine } from "../types";

// A mate's number, as the web app has it (apps/web/src/components/mates/mate-phone.tsx, phone-setup.tsx): getting
// one, whose phone is the owner's, the PIN, and the calls with what was said.

type Ready = Extract<PhoneCheck, { status: "ready" }>;
type Found = Awaited<ReturnType<PhoneApi["search"]>>[number];
const api = () => window.api.phone!;

const usNumber = (e164: string) => { const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164); return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164; };
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const priced = (cents: number, interval: "monthly" | "yearly") => `${usd(cents)} a ${interval === "yearly" ? "year" : "month"}`;
const date = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const moment = (at: number) => (sameDay(at, Date.now()) ? `today at ${clock(at)}` : `${date(at)} at ${clock(at)}`);
const recent = (at: number) => (sameDay(at, Date.now()) ? clock(at) : sameDay(at, Date.now() - 86_400_000) ? "Yesterday" : date(at));
const length = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
/** Carriers send towns in capitals. */
const town = (text: string) => text.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
const OUTCOMES: Record<string, string> = { answered: "Answered", message: "Message taken", verified: "Phone verified", missed: "Missed", refused: "Refused", dropped: "Dropped", failed: "Failed", busy: "Busy", voicemail: "Voicemail", unclear: "Unclear" };

export default function PhonePanel({ mateId }: { mateId: string }) {
  const mate = useMate(mateId), scene = useScene();
  return mate && (scene ?? window.api.phone) ? <PhoneFrame><PhoneOf key={mateId} mate={mate} /></PhoneFrame> : null;
}

/** What was asked for, and then kept up to date. `told`: in a scene, which asks for nothing. */
function useTold<T>(mateId: string, get: (id: string) => Promise<T>, on: (cb: (id: string, next: T) => void) => () => void, told?: T) {
  const [value, setValue] = useState<T | null>(null), [error, setError] = useState(""), [tries, setTries] = useState(0);
  const calls = useRef({ get, on }), ended = useEnded(), still = told !== undefined;
  useEffect(() => {
    if (still) return;
    let heard = false, gone = false;
    const off = calls.current.on((id, next) => { if (id === mateId) { heard = true; setError(""); setValue(next); } });
    calls.current.get(mateId).then((first) => { if (!heard && !gone) { setError(""); setValue(first); } }, (e) => { if (!heard && !gone) setError(errorText(e)); });
    return () => { gone = true; off(); };
  }, [mateId, tries, ended, still]); // again once the sign-in is back
  return { value: told ?? value, error, again: useCallback(() => setTries((n) => n + 1), []) };
}

function PhoneOf({ mate }: { mate: Mate }) {
  const { value: phone, error, again } = useTold<Phone>(mate.id, (id) => api().get(id), (cb) => api().onPhone(cb), useScene()?.phone?.of), ended = useEnded();
  if (ended && !phone?.line) return <Screen mate={mate}><SignInHere /></Screen>;
  if (!phone) return error ? <Screen mate={mate} foot={<Button className={CTA} onClick={again}>Try again</Button>}><p role="alert" data-selectable className="text-xs text-destructive">{error}</p></Screen> : <div aria-busy />;
  if (phone.line) return <Line mate={mate} line={phone.line} />;
  if (phone.unavailable) return <Screen mate={mate}><p className="leading-5 text-muted-foreground">{phone.unavailable}</p></Screen>;
  if (phone.request?.status === "pending") return <Asked mate={mate} request={phone.request} />;
  return <GetNumber mate={mate} phone={phone} again={again} />;
}

const CTA = "h-9! w-full rounded-full!", title = "text-[17px] leading-6 font-medium tracking-tight";
/** One screen of the phone, as a phone's own setup has it: the way back, what it says (which scrolls), and its buttons at the foot. `mate` puts its picture first. */
function Screen({ mate, onBack, foot, children }: { mate?: Mate; onBack?: () => void; foot?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {onBack && <div className="shrink-0 px-3"><Button kind="plain" small onClick={onBack}><ArrowLeft size={13} />Back</Button></div>}
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-3 text-center [scrollbar-width:none] before:mt-auto after:mb-auto">
        {mate && <div className="mb-4"><Portrait face={mate.face} avatar={mate.avatar} at="phone" size={128} /></div>}
        {children}
      </div>
      {foot && <div className="shrink-0 space-y-1.5 px-4 pt-1 pb-1">{foot}</div>}
    </div>
  );
}
const Trouble = ({ error, onRetry }: { error: string; onRetry: () => void }) => (
  <div role="alert" className="flex items-start gap-2 py-3 pr-2 pl-[22px]"><p data-selectable className="min-w-0 flex-1 text-[12px] leading-6 break-words text-destructive">{error}</p><Button kind="quiet" small onClick={onRetry}>Try again</Button></div>
);
const Busy = ({ on, children }: { on: boolean; children: ReactNode }) => <>{on && <Loader size={13} className="animate-spin" />}{children}</>;

// ---- Getting a number. Nothing is charged before the button that names the price.

/** Numbers being bought, by mate. Kept out of the panel, so that closing it neither loses one nor lets it be bought twice. */
type Order = { check: Ready; phoneNumber: string; failed?: string };
const orders = new Map<string, Order>(), listeners = new Set<() => void>();
function setOrder(mateId: string, order: Order | null) { if (order) orders.set(mateId, order); else orders.delete(mateId); listeners.forEach((l) => l()); }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const useOrder = (mateId: string) => useSyncExternalStore(subscribe, () => orders.get(mateId));

async function buy(mateId: string, check: Ready, phoneNumber: string, areaCode: string, done: () => void) {
  const under = orders.get(mateId);
  if (under && !under.failed) return;
  setOrder(mateId, { check, phoneNumber });
  try {
    const got = await api().buy(mateId, { phoneNumber, areaCode });
    if (got.status === "bought" && got.substituted) complain(`That one was just taken, so you got ${usNumber(got.phoneNumber)}.`);
    done();
    setOrder(mateId, null);
  } catch (e) { setOrder(mateId, { check, phoneNumber, failed: errorText(e) }); }
}

type Step = { name: "intro" } | { name: "checking" } | { name: "no-card"; canAddCard: boolean } | { name: "ineligible"; reason: string } | { name: "terms" | "pick"; check: Ready };

function GetNumber({ mate, phone, again }: { mate: Mate; phone: Phone; again: () => void }) {
  const [step, setStep] = useState<Step>({ name: "intro" }), order = useOrder(mate.id);
  const adding = useRef(false), intro = () => setStep({ name: "intro" });

  const check = useCallback(async () => {
    setStep({ name: "checking" });
    try {
      const r = await api().check(mate.id);
      setStep(r.status === "ready" ? { name: "terms", check: r } : r.status === "no-card" ? { name: "no-card", canAddCard: r.canAddCard } : { name: "ineligible", reason: r.reason });
    } catch (e) { complain(e); setStep({ name: "intro" }); }
  }, [mate.id]);
  // Back from the card page in the browser.
  useEffect(() => {
    const back = () => { if (adding.current) { adding.current = false; setOrder(mate.id, null); void check(); } };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [check, mate.id]);
  const addCard = async () => { if (await attempt(api().addCard(mate.id))) adding.current = true; };

  if (order && !order.failed) return <Buying mate={mate} order={order} />;
  if (order?.failed) {
    const declined = /declined|card on file/i.test(order.failed) && !!phone.upgradeUrl;
    return (
      <Notice icon={CircleAlert} bad title={/declined|card on file/i.test(order.failed) ? "The card didn't go through" : "That didn't work"} text={order.failed}>
        {declined && <Working className={CTA} work={addCard}>Use another card</Working>}
        <Button className={CTA} kind={declined ? "plain" : "main"} onClick={() => { setStep({ name: "pick", check: order.check }); setOrder(mate.id, null); }}>Try again</Button>
      </Notice>
    );
  }
  if (step.name === "checking") return <Screen mate={mate}><p role="status" className="flex items-center gap-2 text-muted-foreground"><Loader size={14} className="animate-spin" />Checking billing</p></Screen>;
  if (step.name === "no-card") return <NoCard mateId={mate.id} canAddCard={step.canAddCard} onAdd={addCard} onBack={intro} />;
  if (step.name === "ineligible") return <Notice icon={CircleAlert} title="Not on this plan yet" text={step.reason} onBack={intro} />;
  if (step.name === "terms") return <Terms check={step.check} perMinute={phone.price.creditsPerMinute} onBack={intro} onAgree={() => setStep({ name: "pick", check: step.check })} />;
  if (step.name === "pick") return <Pick mateId={mate.id} check={step.check} onBack={() => setStep({ name: "terms", check: step.check })} onBuy={(n, code) => void buy(mate.id, step.check, n, code, again)} />;

  const { price, request, ineligible, upgradeUrl } = phone;
  return (
    <Screen mate={mate} foot={!ineligible ? <Button className={CTA} onClick={() => void check()}>Get a number</Button>
      : upgradeUrl ? <Button className={CTA} onClick={() => void attempt(window.api.openLink(upgradeUrl))}>Upgrade to get a number</Button>
      : <p className="text-center text-xs text-muted-foreground">{ineligible}</p>}>
      <h2 className={title}>A number for {mate.name}</h2>
      <p className="mt-2.5 flex flex-wrap justify-center gap-1.5 text-xs font-medium whitespace-nowrap tabular-nums [&>span]:rounded-full [&>span]:bg-tint/8 [&>span]:px-2.5 [&>span]:py-1"><span>{usd(price.cents)} / {price.interval === "yearly" ? "year" : "month"}</span><span>{price.creditsPerMinute.toLocaleString()} credits / min</span></p>
      <p className="mt-2.5 text-xs text-muted-foreground">Calls only</p>
      {request?.status === "declined" && <p data-selectable className="mt-2 max-w-64 text-xs text-destructive">Your admin declined {usNumber(request.phoneNumber)}{request.declineReason ? `: ${request.declineReason}` : "."}</p>}
    </Screen>
  );
}

/** A button that shows it is at it, and cannot be pressed twice. */
function Working({ work, className, children }: { work: () => Promise<unknown>; className?: string; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  return <Button className={className} disabled={busy} onClick={async () => { setBusy(true); try { await work(); } finally { setBusy(false); } }}><Busy on={busy}>{children}</Busy></Button>;
}

function Notice({ icon: I, bad, title, text, onBack, children }: { icon: Icon; bad?: boolean; title: string; text: string; onBack?: () => void; children?: ReactNode }) {
  return (
    <Screen onBack={onBack} foot={children}>
      <span className={cn("flex size-14 shrink-0 items-center justify-center rounded-full", bad ? "bg-destructive/10 text-destructive" : "bg-tint/8")}><I size={24} strokeWidth={1.75} /></span>
      <h2 className="mt-4 text-[17px] leading-6 font-medium tracking-tight">{title}</h2>
      <p data-selectable className="mt-1 text-[13px] leading-5 text-muted-foreground">{text}</p>
    </Screen>
  );
}

function NoCard({ mateId, canAddCard, onAdd, onBack }: { mateId: string; canAddCard: boolean; onAdd: () => Promise<void>; onBack: () => void }) {
  const [asked, setAsked] = useState<"sent" | "already" | null>(null);
  if (canAddCard) return <Notice icon={Card} title="Add a card first" text="The number is billed to it." onBack={onBack}><Working className={CTA} work={onAdd}>Add a card</Working></Notice>;
  if (asked) return <Notice icon={Mail} title={asked === "sent" ? "Your admin was asked" : "Already asked today"} text="Come back here once a card is on file." onBack={onBack} />;
  const ask = async () => { try { setAsked((await api().askAdminForCard(mateId)).sent ? "sent" : "already"); } catch (e) { complain(e); } };
  return <Notice icon={Card} title="No card on file yet" text="An admin needs to add one first." onBack={onBack}><Working className={CTA} work={ask}>Ask my admin</Working></Notice>;
}

const table = "w-full divide-y divide-border rounded-2xl bg-tint/5 text-[13px]", cell = "flex min-h-9 flex-wrap items-center justify-between gap-x-3 px-3.5 py-1.5";

function Terms({ check, perMinute, onAgree, onBack }: { check: Ready; perMinute: number; onAgree: () => void; onBack: () => void }) {
  const rows: [string, string][] = [];
  if (check.card) rows.push(["Card", check.card]);
  rows.push(["Today", check.needsApproval ? "Prorated on approval" : check.todayCents !== null ? usd(check.todayCents) : check.card ? "Prorated" : "With your plan"]);
  if (check.alsoDueCents) rows.push(["Also due", usd(check.alsoDueCents)]); // taken by the same charge, so the total is no surprise
  if (check.renewsAt) rows.push(["Renews", date(check.renewsAt)]);
  rows.push(["Calls", `${perMinute.toLocaleString()} credits / min`]);
  return (
    <Screen onBack={onBack} foot={<>
      <Button className={CTA} onClick={onAgree}>{check.needsApproval ? "Agree and request" : "Agree and pick a number"}</Button>
      <p className="text-center text-[11px] leading-4 text-muted-foreground">{check.needsApproval ? "Your admin approves before anything is charged." : "Switch it off any time."}</p>
    </>}>
        <h2><span className="text-[32px] leading-10 font-medium tracking-tight tabular-nums">{usd(check.priceCents)}</span><span className="text-muted-foreground"> / {check.interval === "yearly" ? "year" : "month"}</span></h2>
        <dl className={cn(table, "mt-4")}>{rows.map(([k, v]) => <div key={k} className={cell}><dt className="text-muted-foreground">{k}</dt><dd className="text-right tabular-nums">{v}</dd></div>)}</dl>
    </Screen>
  );
}

function Pick({ mateId, check, onBack, onBuy }: { mateId: string; check: Ready; onBack: () => void; onBuy: (phoneNumber: string, areaCode: string) => void }) {
  const [code, setCode] = useState(""), [found, setFound] = useState<Found[] | null>(null), [searching, setSearching] = useState(false), [chosen, setChosen] = useState<string | null>(null), [error, setError] = useState("");
  const last = useRef("");
  const write = async (typed: string) => {
    const next = typed.replace(/\D/g, "").slice(0, 3);
    setCode(next); setChosen(null); setFound(null); setError(""); setSearching(false);
    last.current = next;
    if (next.length < 3) return;
    if (!/^[2-9]/.test(next)) { setError("No area code starts with 0 or 1."); return; }
    setSearching(true);
    try { const list = await api().search(mateId, next); if (last.current === next) setFound(list); }
    catch (e) { if (last.current === next) setError(errorText(e)); }
    finally { if (last.current === next) setSearching(false); }
  };
  const verb = check.needsApproval ? "Request" : "Get", price = priced(check.priceCents, check.interval);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3"><Button kind="plain" small onClick={onBack}><ArrowLeft size={13} />Back</Button></div>
      <label className="flex shrink-0 items-center justify-between gap-3 px-5 pt-2 pb-2.5">
        <span className="font-medium">Area code</span>
        <input autoFocus inputMode="numeric" autoComplete="off" value={code} placeholder="415" onChange={(e) => void write(e.target.value)} className={cn(inputClass, "w-14! text-center tabular-nums")} />
      </label>
      <div role="radiogroup" aria-label="Numbers" aria-busy={searching} className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-3 [scrollbar-width:none]">
        {searching ? <p role="status" className="flex items-center gap-2 px-2 py-1 text-muted-foreground"><Loader size={14} className="animate-spin" />Looking</p>
          : error ? <p role="alert" data-selectable className="px-2 py-1 text-xs text-destructive">{error}</p>
          : found?.length === 0 ? <p className="px-2 py-1 text-muted-foreground">Nothing in {code} right now. Try another.</p>
          : found?.map((n) => (
            <label key={n.phoneNumber} className={cn("flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2 has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-inset", chosen === n.phoneNumber ? "bg-accent" : "hover:bg-accent/60")}>
              <input type="radio" name="number" className="sr-only" checked={chosen === n.phoneNumber} onChange={() => setChosen(n.phoneNumber)} />
              <span className="shrink-0 tabular-nums">{usNumber(n.phoneNumber)}</span>
              <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{[n.locality && town(n.locality), n.region].filter(Boolean).join(", ")}{n.nearby && " · nearby"}</span>
              <Check size={14} className={chosen === n.phoneNumber ? "" : "invisible"} />
            </label>
          ))}
      </div>
      <div className="shrink-0 px-4 pt-2 pb-1">
        <Button className={cn(CTA, "tabular-nums")} disabled={!chosen} aria-label={chosen ? `${verb} ${usNumber(chosen)} for ${price}` : undefined} onClick={() => { if (chosen) onBuy(chosen, code); }}>
          {chosen ? `${verb} it for ${price}` : "Pick a number"}
        </Button>
      </div>
    </div>
  );
}

function Buying({ mate, order: { check, phoneNumber } }: { mate: Mate; order: Order }) {
  const [second, setSecond] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSecond(true), 2500); return () => clearTimeout(t); }, []);
  return (
    <Screen mate={mate}>
      <p className={cn(title, "tabular-nums")}>{usNumber(phoneNumber)}</p>
      <p role="status" className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"><Loader size={13} className="animate-spin" />{check.needsApproval ? "Asking your admin" : second || !check.card ? "Setting up the number" : `Charging ${check.card}`}</p>
    </Screen>
  );
}

const Asked = ({ mate, request }: { mate: Mate; request: NonNullable<Phone["request"]> }) => (
  <Screen mate={mate} foot={<Button kind="plain" className={CTA} onClick={() => void attempt(api().cancelRequest(mate.id, request.id))}>Cancel request</Button>}>
    <h2 className={title}>Waiting for an admin</h2>
    <p data-selectable className="mt-1 text-[17px] leading-6 font-medium tabular-nums">{usNumber(request.phoneNumber)}</p>
    <p className="mt-1 text-xs text-muted-foreground">Nothing is charged until it's approved.</p>
  </Screen>
);

// ---- The number it has.

const link = "rounded text-muted-foreground transition-colors hover:text-foreground";

function Line({ mate, line }: { mate: Mate; line: PhoneLine }) {
  const [open, setOpen] = useState<"verify" | "pin" | "off" | null>(null), [copied, setCopied] = useState(false);
  const live = line.status === "active", ended = useEnded(), id = mate.id, shut = useCallback(() => setOpen(null), []);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(t); }, [copied]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-3 [scrollbar-width:none]">
      <header className="flex flex-col items-center text-center">
        <Portrait face={mate.face} avatar={mate.avatar} at="phone" size={88} />
        <h2 className="mt-2 text-xs font-medium text-muted-foreground">{mate.name}</h2>
        <div className="flex items-center gap-1 pl-7 text-xl leading-7 font-medium tracking-tight tabular-nums"><span data-selectable>{usNumber(line.phoneNumber)}</span>
          <IconButton label={copied ? "Copied" : "Copy the number"} onClick={async () => setCopied(await attempt(navigator.clipboard.writeText(line.phoneNumber)))}>{copied ? <Check size={14} /> : <Copy size={14} />}</IconButton></div>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden className={cn("size-1.5 rounded-full", live ? "bg-(--going)" : "bg-muted-foreground/60")} />
          {live ? "Answering" : line.status === "provisioning" ? "Being set up" : `Answering until ${line.releaseAt ? moment(line.releaseAt) : "the period ends"}`}</p>
      </header>

      {live && !ended && (
        <div className={cn(table, "mt-4")}>
          <div className={cell}>
            <span className="flex shrink-0 items-center gap-2 text-muted-foreground"><Verified size={14} />Your phone</span>
            {line.ownerCallerNumber
              ? <span className="flex min-w-0 items-center gap-2"><span data-selectable className="truncate tabular-nums">{usNumber(line.ownerCallerNumber)}</span><button type="button" className={link} onClick={() => void attempt(api().forgetPhone(id))}>Forget</button></span>
              : <button type="button" className="flex items-center gap-1 rounded" onClick={() => setOpen("verify")}>Verify<ChevronRight size={12} className="text-muted-foreground" /></button>}
          </div>
          <div className={cell}>
            <span className="flex shrink-0 items-center gap-2 text-muted-foreground"><Pin size={14} />PIN</span>
            {line.pinLockedUntil ? <span className="text-right text-destructive">Locked until {moment(line.pinLockedUntil)}</span>
              : line.hasPin ? <span className="flex items-center gap-2">Once per call<button type="button" className={link} onClick={() => setOpen("pin")}>Change</button><button type="button" className={link} onClick={() => void attempt(api().clearPin(id))}>Remove</button></span>
              : <button type="button" className="flex items-center gap-1 rounded" onClick={() => setOpen("pin")}>Set a PIN<ChevronRight size={12} className="text-muted-foreground" /></button>}
          </div>
          <button type="button" onClick={() => setOpen("off")} className="flex min-h-9 w-full items-center gap-2 rounded-b-2xl px-3.5 text-destructive transition-colors hover:bg-destructive/8"><PhoneOff size={14} />Switch off</button>
        </div>
      )}

      <Recents mateId={id} phoneNumber={line.phoneNumber} />

      {!ended && open === "verify" && <Verify mate={mate} line={line} onClose={shut} />}
      {!ended && open === "pin" && <SetPin mateId={id} onClose={shut} />}
      {!ended && open === "off" && (
        <Confirm title={`Switch ${usNumber(line.phoneNumber)} off?`} yes="Switch off" onClose={shut} onYes={async () => { if (await attempt(api().switchOff(id))) shut(); }}>
          <p className="leading-5">Billing stops now. {mate.name} keeps answering until the end of the period you paid for. After that the number goes back and cannot be recovered.</p>
        </Confirm>
      )}
    </div>
  );
}

function Verify({ mate, line, onClose }: { mate: Mate; line: PhoneLine; onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const issue = async () => { try { setCode((await api().verify(mate.id)).code); } catch (e) { complain(e); } };
  // The call that matches the code is what closes this.
  const verified = code !== null && !line.verifying && !!line.ownerCallerNumber;
  useEffect(() => { if (verified) onClose(); }, [verified, onClose]);
  return (
    <Dialog title="Verify your phone" onClose={onClose}>
      <p className="leading-5">Call {mate.name} on <span data-selectable className="whitespace-nowrap tabular-nums">{usNumber(line.phoneNumber)}</span> from your own phone and enter the code on your keypad. {mate.name} will then know it is you.</p>
      {code !== null && line.verifying ? (
        <div className="mt-4 text-center">
          <p aria-label={`Code ${[...code].join(" ")}`} className="pl-[0.25em] font-mono text-3xl tracking-[0.25em]">{code}</p>
          <p className="mt-2 text-xs text-muted-foreground">Good for ten minutes, three tries.</p>
          <Button kind="plain" small className="mt-1" onClick={() => void issue()}><Refresh size={13} />New code</Button>
        </div>
      ) : <div className="mt-4 flex justify-end"><Working work={issue}>Show me a code</Working></div>}
    </Dialog>
  );
}

function SetPin({ mateId, onClose }: { mateId: string; onClose: () => void }) {
  const [pin, setPin] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), fits = /^\d{4}$/.test(pin);
  const save = async () => {
    if (!fits || busy) return;
    setBusy(true); setError("");
    try { await api().setPin(mateId, pin); onClose(); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title="Your PIN" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p className="leading-5">Four digits you say on the phone before your mate acts on your accounts.</p>
        <input data-focus aria-label="PIN" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => { setPin(e.target.value.replace(/\D/g, "").slice(0, 4)); setError(""); }} className={cn(inputClass, "mx-auto mt-4 block h-10! w-32! pl-[0.4em]! text-center font-mono text-xl! tracking-[0.4em]")} />
        {error && <p role="alert" data-selectable className="mt-2 text-xs text-destructive">{error}</p>}
        <div className="mt-4 flex justify-end gap-1"><Button kind="plain" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!fits || busy}><Busy on={busy}>Save</Busy></Button></div>
      </form>
    </Dialog>
  );
}

// ---- Its calls.

function Recents({ mateId, phoneNumber }: { mateId: string; phoneNumber: string }) {
  const { value: calls, error, again } = useTold<PhoneCall[]>(mateId, (id) => api().calls(id), (cb) => api().onCalls(cb), useScene()?.phone?.calls), [picked, setOpen] = useState<string | null>(null), scene = useScene(), open = scene ? scene.phone?.open ?? null : picked, ended = useEnded();
  if (ended && !calls) return null;
  return (
    <section aria-label="Recents" className="mt-3.5">
      <h3 className="flex h-7 items-center px-2 text-xs font-semibold text-muted-foreground dark:text-muted-foreground/80">Recents</h3>
      {error && !calls ? <Trouble error={error} onRetry={again} />
        : calls?.length === 0 ? <p className="px-2 py-1 leading-5 text-muted-foreground">No calls yet. Call {usNumber(phoneNumber)} to try it.</p>
        : <ul className="space-y-0.5">{calls?.map((c) => <li key={c.id}><CallRow mateId={mateId} call={c} open={open === c.id} onToggle={() => setOpen(open === c.id ? null : c.id)} /></li>)}</ul>}
    </section>
  );
}

function CallRow({ mateId, call: c, open, onToggle }: { mateId: string; call: PhoneCall; open: boolean; onToggle: () => void }) {
  const live = c.endedAt === undefined, missed = c.outcome === "missed" || c.outcome === "dropped" || c.outcome === "failed", I = c.direction === "inbound" ? PhoneIncoming : PhoneOutgoing;
  const who = c.role === "owner" ? "You" : c.otherParty === "anonymous" ? "Withheld" : usNumber(c.otherParty);
  const how = live ? "On the line" : [OUTCOMES[c.outcome ?? ""] ?? c.outcome, c.seconds ? length(c.seconds) : "", c.reportState === "failed" ? "Not passed to the mate" : c.reportState === "pending" && (c.reportAttempts ?? 0) > 0 ? "Not reported yet" : ""].filter(Boolean).join(" · ");
  const row = (
    <>
      <span className="flex h-5 w-4 shrink-0 items-center justify-center"><I size={14} className={live ? "text-(--going)" : missed ? "text-destructive" : "text-muted-foreground"} /><span className="sr-only">{c.direction === "inbound" ? "From" : "To"}</span></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2"><span className={cn("min-w-0 flex-1 truncate leading-5 tabular-nums", missed && "text-destructive")}>{who}</span><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{recent(c.startedAt)}</span></span>
        <span className={cn("block truncate text-xs leading-4", live ? "text-(--going)" : "text-muted-foreground")}>{how}</span>
        {c.summary && <span className={cn("mt-0.5 text-xs leading-4 text-foreground/80", open ? "block" : "line-clamp-2")}>{c.summary}</span>}
      </span>
    </>
  );
  const box = "flex w-full items-start gap-2 rounded-sm px-2 py-1 text-left text-[13px]";
  return c.transcriptLines > 0
    ? <><button type="button" aria-expanded={open} onClick={onToggle} className={cn(box, "transition-colors hover:bg-accent")}>{row}</button>{open && <Said mateId={mateId} callId={c.id} />}</>
    : <div className={box}>{row}</div>;
}

function Said({ mateId, callId }: { mateId: string; callId: string }) {
  const scene = useScene(), still = !!scene, [read, setLines] = useState<Awaited<ReturnType<PhoneApi["said"]>> | null>(null), lines = scene?.phone?.said ?? read, [error, setError] = useState(""), [tries, setTries] = useState(0), ended = useEnded();
  useEffect(() => {
    if (still) return;
    let gone = false;
    api().said(mateId, callId).then((l) => { if (!gone) { setError(""); setLines(l); } }, (e) => { if (!gone) setError(errorText(e)); });
    return () => { gone = true; };
  }, [mateId, callId, tries, ended, still]);
  if (ended && !lines) return <SignInHere className="py-2" />;
  if (error) return <Trouble error={error} onRetry={() => { setError(""); setTries((n) => n + 1); }} />;
  return (
    <ol data-selectable aria-busy={!lines} className="space-y-1 pt-1 pr-2 pb-2 pl-8 text-[13px] leading-[18px]">
      {lines?.map((l, i) => (
        <li key={i} className={cn("flex", l.speaker === "caller" && "justify-end")}>
          <span className={cn("max-w-[88%] rounded-lg px-2.5 py-1.5 [overflow-wrap:anywhere]", l.speaker === "mate" ? "bg-tint/7" : "border border-chat-user-border bg-chat-user-surface")}><span className="sr-only">{l.speaker === "mate" ? "Mate: " : "Caller: "}</span>{l.text}</span>
        </li>
      ))}
    </ol>
  );
}
