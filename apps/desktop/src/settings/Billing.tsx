import { useState } from "react";
import { ArrowUpRight } from "../icons";
import { Button, Confirm, Dialog, inputClass, Labelled, Switch } from "../kit";
import { attempt, cn, errorText } from "../lib";
import type { BillingSettings, Invoice, SettingsApi } from "../types";
import { CloudPage, credits, date } from "./cloud";
import { Empty, Loading, Meter, Row, Section, Table, Tag, tdClass, trClass, Trouble, Value } from "./kit";
import { Foot, useBusy, useOnce, Wrong } from "./parts";

const money = (cents: number, currency = "usd") => (cents / 100).toLocaleString("en-US", { style: "currency", currency: currency.toUpperCase() });
const usNumber = (e164: string) => { const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164); return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164; };

/** Paying is done on the web, so every button that leads there carries the arrow. */
const OnWeb = ({ api, kind, small, children }: { api: SettingsApi; kind?: "main" | "quiet"; small?: boolean; children: string }) => <Button kind={kind ?? "quiet"} small={small} onClick={() => void attempt(api.openWeb("billing"))}>{children}<ArrowUpRight size={13} /></Button>;

function Plan({ of: { plan }, api }: { of: BillingSettings; api: SettingsApi }) {
  const trial = plan.active && plan.trialDaysLeft !== null;
  const state = !plan.active ? plan.why : trial ? `${plan.trialDaysLeft} ${plan.trialDaysLeft === 1 ? "day" : "days"} left` : plan.renewsAt ? `Next payment ${date(plan.renewsAt)}${plan.interval === "yearly" ? ", yearly" : plan.interval === "monthly" ? ", monthly" : ""}` : null;
  return (
    <Section title="Plan">
      <Row label={<span className="flex items-center gap-1.5">{plan.name}<Tag tone={plan.active ? (trial ? "wait" : "good") : "bad"}>{plan.active ? (trial ? "Trial" : "Active") : "Not active"}</Tag></span>} value={state && <span className="whitespace-normal">{state}</span>}>
        <OnWeb api={api} kind={plan.active && !trial ? "quiet" : "main"}>{plan.active && !trial ? (plan.hasCustomer ? "Manage billing" : "Change plan") : "Choose a plan"}</OnWeb>
      </Row>
    </Section>
  );
}

function LimitDialog({ now, api, onClose }: { now: number | null; api: SettingsApi; onClose: () => void }) {
  const [typed, setTyped] = useState(now === null ? "" : String(now / 100)), [busy, setBusy] = useState(false), [wrong, setWrong] = useState("");
  const cents = /^\d{1,7}(\.\d{1,2})?$/.test(typed) ? Math.round(Number(typed) * 100) : null;
  const save = async () => {
    setBusy(true); setWrong("");
    try { await api.setOverageLimit(cents); onClose(); } catch (e) { setWrong(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title="Monthly overage limit" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (cents !== null && !busy) void save(); }}>
        <Labelled label="US dollars a month"><input data-focus inputMode="decimal" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value.replace(/[^\d.]/g, ""))} className={cn(inputClass, "tabular-nums")} /></Labelled>
        {wrong && <Wrong>{wrong}</Wrong>}
        <Foot><Button kind="plain" onClick={onClose}>Cancel</Button><Button type="submit" disabled={cents === null || cents === now || busy}>Set limit</Button></Foot>
      </form>
    </Dialog>
  );
}

function Credits({ of: { credits: c, overage }, api }: { of: BillingSettings; api: SettingsApi }) {
  const [asking, setAsking] = useState<"set" | "remove" | null>(null), shut = () => setAsking(null);
  return (
    <Section title="Credits">
      <Row label="Left this period" value={c.of === null ? `${credits(c.used)} used` : `${credits(c.used)} of ${credits(c.of)} used`} below={c.of !== null && <Meter used={c.percent} className="mt-2 mb-1" />}>
        <span data-selectable className="text-[15px] font-semibold tabular-nums">{c.left === null ? "No limit" : credits(Math.max(0, Math.floor(c.left)))}</span>
      </Row>
      {c.overage > 0 && <Row label="Overage this period" value={`${credits(c.overage)} credits`}><Value>{money(c.overageUsd * 100)}</Value></Row>}
      {overage && (
        <Row label="Monthly overage limit" value={`${money(overage.spentCents)} used so far`}>
          <Value className="mr-1">{overage.limitCents === null ? "No limit" : money(overage.limitCents)}</Value>
          {overage.limitCents !== null && <Button kind="plain" onClick={() => setAsking("remove")}>Remove</Button>}
          <Button kind="quiet" onClick={() => setAsking("set")}>{overage.limitCents === null ? "Set limit" : "Change"}</Button>
        </Row>
      )}
      {asking === "set" && <LimitDialog now={overage?.limitCents ?? null} api={api} onClose={shut} />}
      {asking === "remove" && <Confirm title="Remove the overage limit?" yes="Remove" onClose={shut} onYes={async () => { await attempt(api.setOverageLimit(null)); shut(); }}><p>Use past your credits is then billed without a limit.</p></Confirm>}
    </Section>
  );
}

type Waiting = BillingSettings["phone"]["waiting"][number];
function WaitingRow({ of: w, api }: { of: Waiting; api: SettingsApi }) {
  const [declining, setDeclining] = useState(false), [reason, setReason] = useState(""), [busy, run] = useBusy();
  return (
    <Row as="li" label={<>{w.by} <span className="font-normal text-muted-foreground">for {w.mate}</span></>} value={<span className="tabular-nums">{usNumber(w.phoneNumber)}, asked {date(w.at)}</span>}
      below={declining && (
        <form className="mt-2 mb-1 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); void run(() => api.declinePhone(w.id, reason.trim() || undefined)); }}>
          <input autoFocus aria-label="Reason" placeholder="Reason, if you want to give one" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} className={inputClass}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setDeclining(false); } }} />
          <Button kind="plain" onClick={() => setDeclining(false)}>Cancel</Button><Button kind="danger" type="submit" disabled={busy}>Decline</Button>
        </form>
      )}>
      {!declining && <><Button kind="plain" onClick={() => setDeclining(true)}>Decline</Button><OnWeb api={api}>Approve and pay</OnWeb></>}
    </Row>
  );
}

function Phones({ of: { phone }, api }: { of: BillingSettings; api: SettingsApi }) {
  const [asking, setAsking] = useState<"auto" | BillingSettings["phone"]["lines"][number] | null>(null), shut = () => setAsking(null), [, run] = useBusy();
  const each = `${money(phone.priceCents)} a month`;
  return <>
    <Section title="Phone numbers" action={<span className="text-xs text-muted-foreground tabular-nums">{each} each</span>}>
      <Row label="Members get numbers without approval"><Switch label="Members get numbers without approval" on={phone.approval === "auto"} onChange={(on) => { if (on) setAsking("auto"); else void run(() => api.setPhoneApproval("admin")); }} /></Row>
      {phone.waiting.length > 0 && <ul>{phone.waiting.map((w) => <WaitingRow key={w.id} of={w} api={api} />)}</ul>}
      {phone.lines.length > 0 && <ul>{phone.lines.map((l) => (
        <Row as="li" key={l.id} label={<span data-selectable className="tabular-nums">{usNumber(l.phoneNumber)}</span>} value={`${l.mate} · ${l.owner}`}>
          {l.status === "releasing" ? <Value>Off, answers until {l.releaseAt ? date(l.releaseAt) : "the period ends"}</Value> : <Button kind="quiet" onClick={() => setAsking(l)}>Switch off</Button>}
        </Row>
      ))}</ul>}
    </Section>
    {asking === "auto" && (
      <Dialog title="Let members get numbers?" onClose={shut}>
        <p>Each number is charged to your card at once, {each}, without asking you.</p>
        <Foot><Button kind="plain" data-focus onClick={shut}>Cancel</Button><Button onClick={async () => { await run(() => api.setPhoneApproval("auto")); shut(); }}>Allow</Button></Foot>
      </Dialog>
    )}
    {asking && asking !== "auto" && <Confirm title={`Switch ${usNumber(asking.phoneNumber)} off?`} yes="Switch off" onClose={shut} onYes={async () => { await attempt(api.switchOffPhone(asking.id)); shut(); }} />}
  </>;
}

const TONES: Record<string, "good" | "wait" | "bad"> = { paid: "good", open: "wait", uncollectible: "bad" };
function InvoiceRow({ of: i }: { of: Invoice }) {
  const open = (url: string) => void attempt(window.api.openLink(url)), named = i.number ?? date(i.at);
  return (
    <tr className={trClass}>
      <td className={`${tdClass} whitespace-nowrap`}>{date(i.at)}</td>
      <td className={`${tdClass} w-full max-w-0`}><span data-selectable className="block truncate text-muted-foreground">{i.number ?? "-"}</span></td>
      <td className={tdClass}><Tag tone={TONES[i.status] ?? "quiet"}>{i.status.charAt(0).toUpperCase() + i.status.slice(1)}</Tag></td>
      <td className={`${tdClass} text-right whitespace-nowrap tabular-nums`}>{money(i.cents, i.currency)}</td>
      <td className={`${tdClass} text-right whitespace-nowrap`}>
        {i.url && <Button kind="plain" small aria-label={`View invoice ${named}`} onClick={() => open(i.url!)}>View</Button>}
        {i.pdf && <Button kind="plain" small aria-label={`PDF of invoice ${named}`} onClick={() => open(i.pdf!)}>PDF</Button>}
      </td>
    </tr>
  );
}
function Invoices({ api }: { api: SettingsApi }) {
  const { value, error, retry } = useOnce("", () => api.invoices());
  return (
    <Section title="Invoices">
      {error !== undefined ? <Trouble words={error} onRetry={retry} /> : !value ? <Loading /> : !value.length ? <Empty>No invoices yet</Empty> : (
        <Table label="Invoices" head={[{ name: "Date" }, { name: "Invoice" }, { name: "Status" }, { name: "Amount", className: "text-right" }, { name: "Open", hidden: true }]}>{value.map((i) => <InvoiceRow key={i.id} of={i} />)}</Table>
      )}
    </Section>
  );
}

export default function Billing() {
  return <CloudPage id="billing">{(v, api) => <><Plan of={v} api={api} /><Credits of={v} api={api} /><Phones of={v} api={api} />{v.plan.hasCustomer && <Invoices api={api} />}</>}</CloudPage>;
}
