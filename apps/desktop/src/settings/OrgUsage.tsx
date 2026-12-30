import { useState } from "react";
import { Avatar } from "../Avatar";
import { Button, Dialog, inputClass, Labelled, Segments, Switch } from "../kit";
import { cn, errorText } from "../lib";
import type { MateRow, OrgUsageSettings, SettingsApi, Spent } from "../types";
import { Calls } from "./Calls";
import { CloudPage, credits, date, PersonPicture } from "./cloud";
import { Empty, Figure, Loading, Meter, Row, Section, Select, Table, Tag, tdClass, trClass, Trouble, Value } from "./kit";
import { kindColor } from "./kinds";
import { Foot, useOnce, Wrong } from "./parts";

type Days = 7 | 30 | 90;
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%");
const num = "text-right whitespace-nowrap tabular-nums";
const Share = ({ part, whole }: { part: number; whole: number }) => <span className="inline-block w-9 text-muted-foreground">{share(part, whole)}</span>;

/** What the credits went on: one bar, each kind in its colour, and the figures under it. */
function Split({ of: s }: { of: Spent }) {
  if (!s.total) return null;
  return <>
    <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full">{s.kinds.filter((k) => k.credits > 0).map((k) => <span key={k.kind} className="h-full min-w-[3px]" style={{ width: `${(k.credits / s.total) * 100}%`, background: kindColor(k.kind) }} />)}</div>
    <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 pb-0.5 text-xs">{s.kinds.map((k) => <li key={k.kind} className="flex items-center gap-1.5 tabular-nums"><span aria-hidden className="size-2 rounded-[2px]" style={{ background: kindColor(k.kind) }} />{k.kind}<span className="font-medium">{credits(k.credits)}</span><span className="text-muted-foreground">{share(k.credits, s.total)}</span></li>)}</ul>
  </>;
}

const Face = ({ mate }: { mate: MateRow }) => mate.deleted || !mate.face ? <span aria-hidden className="block size-6 shrink-0 rounded-[7px] border border-dashed border-ring" /> : <Avatar face={mate.face} avatar={mate.avatar} size={24} />;

function Spenders({ of: s }: { of: Spent }) {
  const [deleted, setDeleted] = useState(false), mates = s.mates.filter((m) => deleted || !m.deleted);
  return <>
    <Section title="People">
      {s.people.length ? (
        <Table label="People" head={[{ name: "Person" }, { name: "Mates", className: "text-right" }, { name: "Own", className: "text-right" }, { name: "With mates", className: "text-right" }]}>
          {s.people.map((p) => (
            <tr key={p.userId} className={trClass}>
              <td className={`${tdClass} w-full max-w-0`}><span className="flex min-w-0 items-center gap-2"><PersonPicture person={p} /><span className="truncate font-medium">{p.name}</span></span></td>
              <td className={cn(tdClass, num)}>{p.mates}</td><td className={cn(tdClass, num)}>{credits(p.own)}</td><td className={cn(tdClass, num)}>{credits(p.total)}<Share part={p.total} whole={s.total} /></td>
            </tr>
          ))}
        </Table>
      ) : <Empty>Nobody has used credits</Empty>}
    </Section>
    <Section title="Mates" action={s.mates.some((m) => m.deleted) && <span className="flex items-center gap-2 text-xs text-muted-foreground">Deleted mates<Switch label="Deleted mates" on={deleted} onChange={setDeleted} /></span>}>
      {mates.length ? (
        <Table label="Mates" head={[{ name: "Mate" }, { name: "Owner" }, { name: "Credits", className: "text-right" }]}>
          {mates.map((m) => (
            <tr key={m.mateId} className={trClass}>
              <td className={`${tdClass} w-full max-w-0`}><span className="flex min-w-0 items-center gap-2"><Face mate={m} /><span className={cn("truncate font-medium", m.deleted && "text-muted-foreground")}>{m.name}</span></span></td>
              <td className={`${tdClass} whitespace-nowrap text-muted-foreground`}>{m.owner ?? "-"}</td><td className={cn(tdClass, num)}>{credits(m.credits)}<Share part={m.credits} whole={s.total} /></td>
            </tr>
          ))}
        </Table>
      ) : <Empty>No mate has used credits</Empty>}
    </Section>
  </>;
}

type Wallet = NonNullable<OrgUsageSettings["wallets"]>[number];
const left = (w: Wallet) => (w.left === null ? "No limit" : `${credits(Math.max(0, Math.floor(w.left)))} left`);

function MoveDialog({ wallets, api, onClose }: { wallets: Wallet[]; api: SettingsApi; onClose: () => void }) {
  const [from, setFrom] = useState(wallets[0].userId), [to, setTo] = useState(wallets[1].userId), [typed, setTyped] = useState(""), [busy, setBusy] = useState(false), [wrong, setWrong] = useState("");
  const amount = /^\d+$/.test(typed) ? Number(typed) : 0, giver = wallets.find((w) => w.userId === from), names = wallets.map((w) => ({ id: w.userId, label: w.name, icon: <PersonPicture person={w} size={16} /> }));
  const ready = amount > 0 && from !== to && !busy;
  const move = async () => {
    setBusy(true); setWrong("");
    try { await api.moveCredits({ from, to, credits: amount }); onClose(); } catch (e) { setWrong(errorText(e)); setBusy(false); }
  };
  const line = "flex min-h-9 items-center justify-between gap-3";
  return (
    <Dialog title="Move credits" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ready) void move(); }}>
        <div className={line}><span>From</span><span className="flex min-w-0 items-center gap-2">{giver && <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{left(giver)}</span>}<Select label="From" value={from} options={names} onChange={(id) => { if (id === to) setTo(from); setFrom(id); }} className="max-w-[170px]!" /></span></div>
        <div className={line}><span>To</span><Select label="To" value={to} options={names} onChange={(id) => { if (id === from) setFrom(to); setTo(id); }} className="max-w-[170px]!" /></div>
        <Labelled label="Credits" className="mt-2"><input data-focus inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value.replace(/[^\d]/g, "").slice(0, 12))} className={cn(inputClass, "tabular-nums")} /></Labelled>
        {wrong && <Wrong>{wrong}</Wrong>}
        <Foot><Button kind="plain" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready}>{amount > 0 ? `Move ${credits(amount)}` : "Move"}</Button></Foot>
      </form>
    </Dialog>
  );
}

function Wallets({ wallets, api }: { wallets: Wallet[]; api: SettingsApi }) {
  const [moving, setMoving] = useState(false);
  return (
    <Section title="Credits left by person" action={wallets.length > 1 && <Button kind="quiet" small onClick={() => setMoving(true)}>Move credits</Button>}>
      {wallets.length ? <ul>{wallets.map((w) => (
        <Row as="li" key={w.userId} icon={<PersonPicture person={w} />} value={`${credits(w.used)} used${w.overage > 0 ? `, ${credits(w.overage)} over` : ""}`}
          label={<span className="flex min-w-0 items-center gap-1.5"><span className="truncate">{w.name}</span>{w.isYou && <Tag>You</Tag>}{!w.canSpend && <Tag tone="bad">{w.why ?? "Out of credits"}</Tag>}</span>}>
          {w.percentLeft !== null && <Meter used={100 - w.percentLeft} className="w-24" />}<Value className="min-w-[96px] text-right">{left(w)}</Value>
        </Row>
      ))}</ul> : <Empty>Nobody yet</Empty>}
      {moving && <MoveDialog wallets={wallets} api={api} onClose={() => setMoving(false)} />}
    </Section>
  );
}

function Everything({ of: v, days, api }: { of: OrgUsageSettings; days: Days; api: SettingsApi }) {
  const { value: s, error, late, retry } = useOnce(String(days), () => api.spent(days));
  return <>
    {error !== undefined ? <Section><Trouble words={error} onRetry={retry} /></Section> : !s ? <Section><Loading rows={5} /></Section> : (
      <div aria-busy={late} className={cn("flex flex-col gap-7 transition-opacity", late && "opacity-50")}>
        <Section bare><Figure label="Credits used" value={credits(s.total)} more={s.since !== null && `since ${date(s.since)}`}>{s.total > 0 && <Split of={s} />}</Figure></Section>
        <Spenders of={s} />
      </div>
    )}
    {v.wallets && <Wallets wallets={v.wallets} api={api} />}
    <Calls mine={false} days={days} kinds={v.kinds} people={v.people} />
  </>;
}

export default function OrgUsage() {
  const [days, setDays] = useState<Days>(30);
  return (
    <CloudPage id="org-usage" action={() => <Segments label="Days shown" value={String(days)} onChange={(d) => setDays(Number(d) as Days)} options={["7", "30", "90"].map((d) => ({ id: d, label: `${d} days` }))} />}>
      {(v, api) => <Everything of={v} days={days} api={api} />}
    </CloudPage>
  );
}
