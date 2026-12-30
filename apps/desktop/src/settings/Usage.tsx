import { useState } from "react";
import { Button, Dialog, IconButton } from "../kit";
import { Eye } from "../icons";
import { cn } from "../lib";
import { ModelMark } from "../ModelMark";
import type { AutoSaved, MyUsageSettings } from "../types";
import { Calls } from "./Calls";
import { CloudPage, credits, date } from "./cloud";
import { Figure, Figures, Meter, Section } from "./kit";

/** What the person looking has spent: this billing period, the last 90 days, and every call. */
export default function Usage() {
  return (
    <CloudPage id="usage">{({ used, saved, days, kinds }) => <>
      <Figures>
        {used && (
          <Figure label="Credits used" corner={used.period && <span className="shrink-0 tabular-nums">{date(used.period.start)} - {date(used.period.end)}</span>}
            value={used.of === null ? credits(used.credits) : `${Math.round(used.percent)}%`} more={used.of === null ? "No cap" : `${credits(used.credits)} of ${credits(used.of)}`}>
            {used.of !== null && <Meter used={used.percent} />}
          </Figure>
        )}
        {saved && <Saved saved={saved} />}
      </Figures>
      <Activity days={days} />
      <Calls mine days={90} kinds={kinds} />
    </>}</CloudPage>
  );
}

// ---- What Casuro Auto saved (the web's usage/auto-savings.tsx)

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 3 : 2 }).format(n);
const rate = (n: number) => `$${Number(n.toFixed(3))}`;
// From apps/web/public/agents.
const logos = import.meta.glob<string>("../agents/*.svg", { query: "?inline", import: "default", eager: true });
/** Marks of one black shape take the colour of the text around them. */
const ONE_SHAPE = new Set(["grok-bot"]);

function AgentLogo({ agent, size }: { agent: AutoSaved["agents"][number]; size: number }) {
  const file = agent.logo && logos[`../agents/${agent.logo}.svg`];
  if (!file) return <ModelMark model={{ id: "", name: agent.name, provider: agent.vendor }} size={size} />;
  return <img src={file} alt="" draggable={false} width={size} height={size} className={cn("shrink-0 object-contain", ONE_SHAPE.has(agent.logo!) && "dark:invert")} />;
}

function Saved({ saved }: { saved: AutoSaved }) {
  const [comparing, setComparing] = useState(false), used = saved.calls > 0, percent = used ? Math.min(100, Math.max(0, Math.round(saved.percent))) : 0;
  return (
    <Figure label="Saved with Auto" value={usd(Math.max(0, saved.usd))} more={used ? `${percent}% less than other agents` : "Auto not used yet"}
      corner={<Button kind="quiet" small className="-my-1" onClick={() => setComparing(true)}>Compare</Button>}>
      <Meter used={percent} plain />
      {comparing && <Compare saved={saved} onClose={() => setComparing(false)} />}
    </Figure>
  );
}

/** What the same calls would have cost on the model each other agent runs on. */
function Compare({ saved, onClose }: { saved: AutoSaved; onClose: () => void }) {
  const [open, setOpen] = useState<string | null>(null), used = saved.calls > 0;
  return (
    <Dialog title="Auto against other agents" wide onClose={onClose}>
      {used && <p className="mb-2 text-muted-foreground tabular-nums">{saved.calls.toLocaleString("en-US")} calls, {usd(saved.actualUsd)} with Auto</p>}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {saved.agents.map((a) => (
          <li key={a.name} className="px-3 py-1.5">
            <div className="flex min-h-7 items-center gap-2.5">
              <AgentLogo agent={a} size={16} /><span className="font-medium">{a.name}</span>
              <IconButton label={`How ${a.name} is compared`} aria-expanded={open === a.name} onClick={() => setOpen(open === a.name ? null : a.name)}><Eye size={14} /></IconButton>
              <span className="ml-auto tabular-nums">{!used || a.savedUsd === null ? <span className="text-muted-foreground">-</span> : a.savedUsd >= 0 ? <span className="font-medium text-(--going)">Saved {usd(a.savedUsd)}</span> : <span className="text-muted-foreground">{usd(-a.savedUsd)} more</span>}</span>
            </div>
            {open === a.name && (
              <dl className="mt-1 mb-1.5 space-y-1 rounded-md bg-tint/8 px-2.5 py-2 text-xs tabular-nums [&>div]:flex [&>div]:justify-between [&>div]:gap-3 [&_dt]:text-muted-foreground">
                <div><dt>Model</dt><dd>{a.model}</dd></div>
                <div><dt>Price, per 1M tokens</dt><dd>{rate(a.priceIn)} in, {rate(a.priceOut)} out</dd></div>
                {used && a.wouldCostUsd !== null && <div><dt>The same calls</dt><dd>{usd(a.wouldCostUsd)}</dd></div>}
                <p data-selectable className="pt-0.5 text-muted-foreground">{a.basis}</p>
              </dl>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

// ---- The days

const utc = (at: number, how: Intl.DateTimeFormatOptions) => new Date(at).toLocaleDateString("en-US", { ...how, timeZone: "UTC" }); // a day of the ledger begins at midnight UTC

/** Ninety days, a bar each. The one pointed at, or reached with the arrow keys, is said at the right. */
function Activity({ days }: { days: MyUsageSettings["days"] }) {
  const [at, setAt] = useState<number | null>(null), most = Math.max(1, ...days.map((d) => d.credits)), total = days.reduce((n, d) => n + d.credits, 0), day = at === null ? undefined : days[at];
  return (
    <Section title="Activity" action={<span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">{day ? `${utc(day.at, { weekday: "short", month: "short", day: "numeric" })}: ` : `${days.length} days: `}<span className="font-medium text-foreground">{credits(day ? day.credits : total)}</span> credits</span>}>
      <div role="group" aria-label={`Credits used in the last ${days.length} days`} tabIndex={0} className="plain-focus rounded-md pt-3 pb-2 focus-visible:ring-[3px] focus-visible:ring-ring/50" onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={(e) => { const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0; if (by) { e.preventDefault(); setAt((n) => Math.min(days.length - 1, Math.max(0, (n ?? days.length) + by))); } }}>
        <div className="flex h-[104px] items-stretch border-b border-border">
          {days.map((d, i) => (
            <span key={d.at} onPointerEnter={() => setAt(i)} className="flex min-w-0 flex-1 items-end px-[0.5px] sm:px-px">
              <span className={cn("block w-full rounded-t-[2px] bg-casuro-blue transition-opacity", at !== null && at !== i && "opacity-40")} style={{ height: d.credits ? `max(2px, ${(d.credits / most) * 100}%)` : 0 }} />
            </span>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-2xs text-muted-foreground tabular-nums">{[0, 1, 2, 3].map((n) => days[Math.round((n / 3) * (days.length - 1))]).map((d, n) => d && <span key={n}>{utc(d.at, { month: "short", day: "numeric" })}</span>)}</div>
      </div>
    </Section>
  );
}
