import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, FileIcon, ImageIcon, Sound, TypeText, type Icon } from "../icons";
import { Button, Dialog, Menu, type MenuItem } from "../kit";
import { cn } from "../lib";
import { ModelMark } from "../ModelMark";
import type { ModelChoice, ModelRow, ModelsSettings, ModelWork, SettingsApi } from "../types";
import { CloudPage } from "./cloud";
import { Empty, KeptSwitch, Row, SearchField, Section, Select, Table, Tag, tdClass, trClass, Value } from "./kit";

/** Which model each kind of work runs on, and which models the organization allows. */
export default function Models() {
  return <CloudPage id="models">{(v, api) => <><Work v={v} api={api} /><Allowed v={v} api={api} /></>}</CloudPage>;
}

// ---- Names and ratings are the web's (apps/web/src/lib/mate-chat/model-facts.ts).
const short = (name: string) => (name.includes(":") ? name.slice(name.indexOf(":") + 1).trim() : name);
const price = (n: number) => (n === 0 ? "Free" : `$${n < 1 || n % 1 ? n.toFixed(2) : n}`);
const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
type Rating = { filled: number; label: string } | null;
const speedOf = (n: number | null): Rating => (n === null ? null : n >= 200 ? { filled: 4, label: "Fastest" } : n >= 100 ? { filled: 3, label: "Fast" } : n >= 50 ? { filled: 2, label: "Moderate" } : { filled: 1, label: "Slow" });
const reasoningOf = (n: number | null): Rating => (n === null ? null : n >= 47 ? { filled: 5, label: "Highest" } : n >= 40 ? { filled: 4, label: "Higher" } : n >= 30 ? { filled: 3, label: "High" } : n >= 15 ? { filled: 2, label: "Moderate" } : { filled: 1, label: "Low" });
const context = (n: number | null) => (!n ? "-" : n >= 1_000_000 ? `${Number((n / 1_000_000).toFixed(1))}M` : `${Math.round(n / 1000)}K`);
const PROVIDERS: Record<string, string> = { openai: "OpenAI", "x-ai": "xAI", "z-ai": "Z.ai", moonshotai: "Moonshot AI", deepseek: "DeepSeek", "meta-llama": "Meta", mistralai: "Mistral", xiaomi: "Xiaomi", minimax: "MiniMax", nvidia: "NVIDIA" };
const maker = (id: string) => PROVIDERS[id] ?? id.split("-").map(cap).join(" ");

const KINDS: { id: string; label: string; icon: Icon }[] = [{ id: "text", label: "Text", icon: TypeText }, { id: "image", label: "Images", icon: ImageIcon }, { id: "file", label: "Files", icon: FileIcon }, { id: "audio", label: "Audio", icon: Sound }];
/** What it takes or makes: what it does not is faint, in its own place, so a column can be read down. */
function Takes({ kinds }: { kinds: string[] }) {
  return <span role="img" aria-label={KINDS.filter((k) => kinds.includes(k.id)).map((k) => k.label).join(", ")} title={KINDS.filter((k) => kinds.includes(k.id)).map((k) => k.label).join(", ")} className="inline-flex items-center gap-1.5 align-middle">{KINDS.map(({ id, icon: I }) => <I key={id} size={13} className={kinds.includes(id) ? undefined : "opacity-20"} />)}</span>;
}
function Rated({ rating, of }: { rating: Rating; of: number }) {
  if (!rating) return <span className="text-muted-foreground" title="Not rated">-</span>;
  return <span role="img" aria-label={rating.label} title={rating.label} className="inline-flex items-center gap-[3px] align-middle">{Array.from({ length: of }, (_, i) => <span key={i} className={cn("h-2.5 w-1 rounded-full bg-current", i >= rating.filled && "opacity-15")} />)}</span>;
}

// ---- Which model each kind of work runs on

function Work({ v, api }: { v: ModelsSettings; api: SettingsApi }) {
  const [open, setOpen] = useState<string | null>(null), work = v.work.find((w) => w.key === open);
  const now = (w: ModelWork) => { const changed = w.tasks.filter((t) => t.model).length; return w.model ? short(w.model.name) : changed ? `${changed} of ${w.tasks.length} tasks changed` : "Defaults"; };
  if (!v.work.length) return null;
  return (
    <Section title="Model for each kind of work">
      {v.work.map((w) => <Row key={w.key} label={w.name} onOpen={() => setOpen(w.key)}>{now(w)}</Row>)}
      {work && (
        <Dialog title={work.name} wide onClose={() => setOpen(null)}>
          <div className="divide-y divide-border rounded-lg border border-border px-3">
            <Row label={`One model for all ${work.tasks.length}`}><Choice label={work.name} value={work.model?.id ?? null} none="Per task" choices={work.choices} canChange={v.canChange} onChoose={(id) => api.chooseModel(work.key, id)} /></Row>
            {work.tasks.map((t) => (
              <Row key={t.key} label={<span title={t.about}>{t.name}</span>} value={t.ignored ?? undefined}>
                <Choice label={t.name} value={t.model} none={work.model ? `Follow (${short(t.runsOn.name)})` : `Default (${short(t.runsOn.name)})`} runsOn={t.runsOn} choices={t.choices} canChange={v.canChange && !t.fixed} onChoose={(id) => api.chooseModel(t.key, id)} />
              </Row>
            ))}
          </div>
        </Dialog>
      )}
    </Section>
  );
}
function Choice({ label, value, none, runsOn, choices, canChange, onChoose }: { label: string; value: string | null; none: string; runsOn?: ModelChoice; choices: ModelChoice[]; canChange: boolean; onChoose: (id: string | null) => Promise<void> }) {
  if (!canChange) return <Value>{short(choices.find((c) => c.id === value)?.name ?? runsOn?.name ?? none)}</Value>;
  return <Select label={label} value={value ?? ""} find={choices.length > 8 ? "Find a model" : undefined} onSave={(id) => onChoose(id || null)}
    options={[{ id: "", label: none, icon: runsOn && <ModelMark model={runsOn} size={13} /> }, ...choices.map((c) => ({ id: c.id, label: short(c.name), icon: <ModelMark model={c} size={13} /> }))]} />;
}

// ---- Every model, and which are allowed

const PAGE = 10;
type Sort = "smartest" | "cheapest" | "name";
const FILTERS = {
  State: [["on", "Allowed"], ["used", "In use"]], Tier: [["frontier", "Frontier"], ["standard", "Standard"], ["economy", "Economy"]],
  Takes: KINDS.map((k) => [`in:${k.id}`, k.label]), Makes: KINDS.map((k) => [`out:${k.id}`, k.label]),
} as Record<string, [string, string][]>;

function Allowed({ v, api }: { v: ModelsSettings; api: SettingsApi }) {
  const [words, setWords] = useState(""), [sort, setSort] = useState<Sort>("smartest"), [only, setOnly] = useState<string[]>([]), [limit, setLimit] = useState(PAGE), [open, setOpen] = useState<string | null>(null);
  const shown = useMemo(() => {
    const w = words.trim().toLowerCase(), tiers = FILTERS.Tier.map(([id]) => id).filter((id) => only.includes(id));
    // All of what was ticked, but for tiers: a model has one.
    const list = v.models.filter((m) => (!w || `${m.name} ${m.id} ${maker(m.provider)}`.toLowerCase().includes(w)) && (!only.includes("on") || m.on) && (!only.includes("used") || m.uses > 0) && (!tiers.length || tiers.includes(m.tier ?? ""))
      && only.every((f) => (f.startsWith("in:") ? m.input.includes(f.slice(3)) : f.startsWith("out:") ? m.output.includes(f.slice(4)) : true)));
    return sort === "cheapest" ? [...list].sort((a, b) => a.priceIn + a.priceOut - b.priceIn - b.priceOut) : sort === "name" ? [...list].sort((a, b) => short(a.name).localeCompare(short(b.name))) : list;
  }, [v.models, words, sort, only]);
  const model = v.models.find((m) => m.id === open), start = () => setLimit(PAGE);
  const filters: MenuItem[] = Object.entries(FILTERS).flatMap(([heading, list]) => [{ heading }, ...list.map(([id, label]): MenuItem => ({ label, checked: only.includes(id), onPick: () => { setOnly((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id])); start(); } }))]);
  return (
    <div>
      <Section title="Allowed models" bare>
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <SearchField label="Search models" value={words} onChange={(w) => { setWords(w); start(); }} className="w-[200px]" />
          <Menu label="Filter" items={[...(only.length ? [{ label: "Clear filters", onPick: () => { setOnly([]); start(); } }, "line" as const] : []), ...filters]}
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-muted-foreground outline-none hover:bg-tint/8 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:bg-tint/8" trigger={<>Filter{only.length > 0 && <Tag>{only.length}</Tag>}<ChevronDown size={14} /></>} />
          <span className="flex-1" /><Select label="Sort" value={sort} onChange={(s) => { setSort(s); start(); }} options={[{ id: "smartest", label: "Smartest first" }, { id: "cheapest", label: "Cheapest first" }, { id: "name", label: "A to Z" }]} />
        </div>
      </Section>
      <Section>
        {!shown.length ? <Empty>Nothing found</Empty> : (
          <div className="@container">
            <Table label="Models" head={[{ name: "Model", className: "w-full" }, { name: "Takes", className: WIDE }, { name: "Context", className: cn(WIDE, "text-right") }, { name: "Price per 1M", className: "text-right" }, { name: "Speed", className: WIDE }, { name: "Reasoning", className: WIDE }, { name: "Allowed", className: "text-right" }]}>
              {shown.slice(0, limit).map((m) => (
                <tr key={m.id} className={trClass}>
                  <td className={cn(tdClass, "max-w-0")}>
                    <button type="button" onClick={() => setOpen(m.id)} className="flex max-w-full items-center gap-2 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                      <ModelMark model={m} size={16} />
                      <span className="min-w-0"><span className="flex items-center gap-1.5"><span className="truncate leading-[17px] font-medium">{short(m.name)}</span>{m.uses > 0 && <Tag tone="good" title={`${m.uses} ${m.uses === 1 ? "task runs" : "tasks run"} on this model`}>In use</Tag>}</span>
                        <span className="block truncate text-xs leading-4 text-muted-foreground">{maker(m.provider)}{m.tier && ` · ${cap(m.tier)}`}</span></span>
                    </button>
                  </td>
                  <td className={cn(tdClass, WIDE)}><Takes kinds={m.input} /></td>
                  <td className={cn(tdClass, WIDE, "text-right tabular-nums")}>{context(m.context)}</td>
                  <td className={cn(tdClass, "text-right whitespace-nowrap tabular-nums")} title={`${price(m.priceIn)} in, ${price(m.priceOut)} out`}>{m.priceIn || m.priceOut ? <>{price(m.priceIn)}<span className="text-muted-foreground"> · </span>{price(m.priceOut)}</> : "Free"}</td>
                  <td className={cn(tdClass, WIDE)}><Rated rating={speedOf(m.speed)} of={4} /></td>
                  <td className={cn(tdClass, WIDE)}><Rated rating={reasoningOf(m.intelligence)} of={5} /></td>
                  <td className={cn(tdClass, "text-right")}><On m={m} v={v} api={api} /></td>
                </tr>
              ))}
            </Table>
          </div>
        )}
      </Section>
      {shown.length > limit && <div className="mt-3 flex justify-center"><Button kind="quiet" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, shown.length - limit)} more</Button></div>}
      {model && <Details m={model} v={v} api={api} onClose={() => setOpen(null)} />}
    </div>
  );
}
/** Columns that go first where the page is narrow; the details have them. */
const WIDE = "hidden @min-[620px]:table-cell";
const On = ({ m, v, api }: { m: ModelRow; v: ModelsSettings; api: SettingsApi }) => (v.canChange ? <KeptSwitch label={`Allow ${short(m.name)}`} on={m.on} onSave={(on) => api.setModel(m.id, on)} /> : <Value>{m.on ? "Yes" : "No"}</Value>);

function Details({ m, v, api, onClose }: { m: ModelRow; v: ModelsSettings; api: SettingsApi; onClose: () => void }) {
  const speed = speedOf(m.speed), reasoning = reasoningOf(m.intelligence), tokens = (n: number | null) => (n ? `${n.toLocaleString("en-US")} tokens` : "-"), index = (n: number | null) => (n === null ? "-" : n.toFixed(1)), yes = (b: boolean) => (b ? "Yes" : "No");
  const facts: [string, ReactNode][] = [
    ["Takes", <Takes kinds={m.input} />], ["Makes", <Takes kinds={m.output} />],
    ["Speed", speed ? <>{speed.label}, {Math.round(m.speed!)} tokens/s</> : "Not rated"], ["Reasoning", reasoning ? <>{reasoning.label}, {index(m.intelligence)}</> : "Not rated"],
    ["Input price", `${price(m.priceIn)} / 1M`], ["Output price", `${price(m.priceOut)} / 1M`], ...(m.priceCacheRead !== null ? [["Cache read", `${price(m.priceCacheRead)} / 1M`] as [string, ReactNode]] : []),
    ["Cost per task", m.costPerTaskUsd === null ? "-" : `$${m.costPerTaskUsd.toFixed(4)}`], ["Context", tokens(m.context)], ["Longest answer", tokens(m.maxOutput)],
    ["Coding index", index(m.coding)], ["Math index", index(m.math)], ["First token", m.firstToken === null ? "-" : `${m.firstToken.toFixed(2)}s`],
    ["Tools", yes(m.tools)], ["Reasoning control", yes(m.reasoning)], ["Structured output", yes(m.structured)],
  ];
  return (
    <Dialog title={short(m.name)} form onClose={onClose}>
      <div className="-mx-5 -mb-5 min-h-0 overflow-y-auto px-5 pb-5">
        <div className="mb-3 flex items-center gap-3 rounded-lg border border-border px-3 py-2">
          <ModelMark model={m} size={24} /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{maker(m.provider)}</span><span data-selectable className="block truncate font-mono text-2xs text-muted-foreground">{m.id}</span></span>
          <span className="text-muted-foreground">Allowed</span><On m={m} v={v} api={api} />
        </div>
        <dl className="divide-y divide-border rounded-lg border border-border px-3">{facts.map(([k, x]) => <div key={k} className="flex min-h-8 items-center justify-between gap-3"><dt className="text-muted-foreground">{k}</dt><dd className="font-medium tabular-nums">{x}</dd></div>)}</dl>
        {m.about && <p data-selectable className="mt-3 text-muted-foreground">{m.about}</p>}
      </div>
    </Dialog>
  );
}
