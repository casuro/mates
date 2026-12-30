// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/settings. See THIRD_PARTY_NOTICES.md.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, StillSearch, X } from "../icons";
import { Button, IconButton, inputClass, Menu, Switch, type MenuItem } from "../kit";
import { attempt, cn } from "../lib";

// How every page of Settings is drawn: Page > Section > Row, with one control at the right of a row. The controls are
// the app's own (../kit: Button, IconButton, Switch, Segments, Menu, Dialog, Confirm) and the ones below.
// No line that explains, anywhere: what is under a label is a value or a state.

const ring = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** A page: its name, its one main action at the right, and its sections. */
export function Page({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h1 className="min-w-0 truncate text-[22px] leading-7 font-semibold tracking-[-0.01em]">{title}</h1>
        {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
      </div>
      <div className="flex min-w-0 flex-col gap-7">{children}</div>
    </div>
  );
}

const card = "min-w-0 overflow-hidden rounded-xl border border-border bg-card";

/** A title over a card of rows. The search scrolls to a section by its title. `bare`: no card, for something that draws its own. */
export function Section({ title, action, bare, children, className }: { title?: string; action?: ReactNode; bare?: boolean; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn("min-w-0", className)}>
      {(title || action) && (
        <div className="mb-2 flex min-h-6 items-center justify-between gap-3">
          {title && <h2 className="min-w-0 truncate text-[14px] leading-5 font-semibold">{title}</h2>}
          {action && <div className="ml-auto flex shrink-0 items-center gap-1.5">{action}</div>}
        </div>
      )}
      {bare ? children : <div className={cn(card, "divide-y divide-border px-4 [&>ul]:divide-y [&>ul]:divide-border")}>{children}</div>}
    </section>
  );
}

/**
 * One setting: what it is at the left, its one control at the right, which goes under it where there is no room.
 * `value` is a value or a state under the label ("Up to date"), never a line that explains. With `onOpen` the whole
 * row is the button, with a chevron; what is in `children` then only shows. `as="li"` inside a <ul>.
 */
export function Row({ label, value, icon, children, onOpen, below, as: As = "div", className }: {
  label: ReactNode; value?: ReactNode; /** An icon, a logo or a face, at its own size. */ icon?: ReactNode; children?: ReactNode;
  onOpen?: () => void; /** Under the whole row: a field that opened, a meter. */ below?: ReactNode; as?: "div" | "li"; className?: string;
}) {
  const words = <>
    {icon && <span className="flex shrink-0 items-center justify-center">{icon}</span>}
    <span className="flex min-w-0 grow basis-32 flex-col">
      <span className="min-w-0 truncate font-medium">{label}</span>
      {value !== undefined && value !== null && <span className="min-w-0 truncate text-xs leading-[17px] text-muted-foreground">{value}</span>}
    </span>
  </>;
  if (onOpen) return (
    <As className={className}>
      <button type="button" onClick={onOpen} className="plain-focus -mx-4 flex min-h-11 w-[calc(100%+32px)] items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-tint/6 focus-visible:bg-tint/14">
        {words}{children && <span className="flex max-w-full shrink-0 items-center gap-2 text-muted-foreground">{children}</span>}<ChevronRight size={14} className="shrink-0 text-muted-foreground" />
      </button>
      {below}
    </As>
  );
  return (
    <As className={cn("py-2", className)}>
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2">{words}{children && <div className="flex max-w-full shrink-0 items-center gap-1.5">{children}</div>}</div>
      {below}
    </As>
  );
}

/** A value at the end of a row, for reading and copying. */
export const Value = ({ children, className }: { children: ReactNode; className?: string }) => <span data-selectable className={cn("text-muted-foreground tabular-nums", className)}>{children}</span>;

/** A state in a word or two. */
export function Tag({ tone = "quiet", children, title }: { tone?: "quiet" | "good" | "wait" | "bad"; children: ReactNode; title?: string }) {
  return <span title={title} className={cn("inline-flex h-[18px] shrink-0 items-center rounded-md px-1.5 text-2xs font-medium", tone === "good" ? "bg-(--going)/12 text-(--going)" : tone === "bad" ? "bg-destructive/12 text-destructive" : tone === "wait" ? "bg-casuro-yellow/18 text-foreground" : "bg-tint/10 text-muted-foreground")}>{children}</span>;
}

/** What was just picked, shown while it is being kept; what is kept again if that fails, with the words why. */
function useKept<T>(value: T, onSave?: (v: T) => Promise<unknown>) {
  const [picked, setPicked] = useState<{ v: T; from: T } | null>(null);
  // Kept, and the page has it: or it says something else by now, which is then right.
  useEffect(() => setPicked(null), [value]);
  const save = async (v: T) => { setPicked({ v, from: value }); if (!await attempt(onSave!(v))) setPicked(null); };
  return { now: picked && picked.from === value ? picked.v : value, save };
}
/** A switch that keeps what it is set to. */
export function KeptSwitch({ label, on, onSave }: { label: string; on: boolean; onSave: (on: boolean) => Promise<unknown> }) {
  const { now, save } = useKept(on, onSave);
  return <Switch label={label} on={now} onChange={(v) => void save(v)} />;
}

/** What a button that opens a list looks like. */
export const selectClass = cn("flex h-7 max-w-[220px] min-w-0 items-center gap-1.5 rounded-md border border-input bg-background pr-1.5 pl-2 text-[13px] transition-colors hover:bg-tint/6 aria-expanded:bg-tint/8 dark:bg-input/30", ring);

/** One of a list, in a menu. With `onSave` it is kept, and shown at once; `onChange` only says it. `find` puts a search field over a long one, with these words. */
export function Select<T extends string>({ label, value: kept, options, onChange, onSave, find, disabled, className }: {
  label: string; value: T; options: { id: T; label: string; icon?: ReactNode }[]; onChange?: (v: T) => void; onSave?: (v: T) => Promise<unknown>; find?: string; disabled?: boolean; className?: string;
}) {
  const { now: value, save } = useKept(kept, onSave), now = options.find((o) => o.id === value);
  if (disabled) return <Value>{now?.label ?? value}</Value>;
  return (
    <Menu label={label} align="right" find={find} items={options.map((o): MenuItem => ({ label: o.label, icon: o.icon, checked: o.id === value, onPick: () => { if (o.id !== value) { if (onSave) void save(o.id); else onChange?.(o.id); } } }))}
      className={cn(selectClass, className)}
      trigger={<>{now?.icon}<span className="min-w-0 truncate">{now?.label ?? value}</span><ChevronDown size={14} className="shrink-0 text-muted-foreground" /></>} />
  );
}

/** Words that are kept with Enter or on leaving the field. Escape puts back what was there, and so does a save that fails. */
export function TextField({ label, value, onSave, placeholder, maxLength, needed, className }: {
  label: string; value: string; onSave: (v: string) => Promise<unknown>; placeholder?: string; maxLength?: number; /** Left empty, it goes back. */ needed?: boolean; className?: string;
}) {
  const [text, setText] = useState(value), [busy, setBusy] = useState(false), drop = useRef(false);
  useEffect(() => setText(value), [value]);
  const save = async () => {
    const next = text.trim();
    if (drop.current || next === value || (needed && !next)) { drop.current = false; setText(value); return; }
    setBusy(true);
    if (!await attempt(onSave(next))) setText(value);
    setBusy(false);
  };
  return (
    <input aria-label={label} value={text} placeholder={placeholder} maxLength={maxLength} disabled={busy} spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={() => void save()}
      onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") e.currentTarget.blur(); else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); drop.current = true; e.currentTarget.blur(); } }}
      className={cn(inputClass, "w-[220px]!", className)} />
  );
}

/** The search over a list, and in Settings' sidebar. Escape empties it first. */
export function SearchField({ label, value, onChange, className, ...more }: { label: string; value: string; onChange: (v: string) => void; className?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className={cn("relative min-w-0", className)}>
      <StillSearch size={14} className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground" />
      <input ref={ref} aria-label={label} placeholder={label} value={value} spellCheck={false} {...more} onChange={(e) => onChange(e.target.value)} className={cn(inputClass, "pl-7! pr-7!")}
        onKeyDown={(e) => { if (e.key === "Escape" && value) { e.preventDefault(); e.stopPropagation(); onChange(""); } else more.onKeyDown?.(e); }} />
      {value && <IconButton label="Clear search" onClick={() => { onChange(""); ref.current?.focus(); }} className="absolute! top-1/2 right-0.5 -translate-y-1/2"><X size={14} /></IconButton>}
    </div>
  );
}

/** A share used, 0 to 100: green while all is well, then yellow, then red. `plain`: a share of something that is not running out. */
export function Meter({ used, plain, className }: { used: number; plain?: boolean; className?: string }) {
  const at = Math.min(100, Math.max(0, used));
  return (
    <span aria-hidden className={cn("block h-1.5 overflow-hidden rounded-full bg-tint/18", className)}>
      <span className={cn("block h-full rounded-full", plain ? "bg-foreground/70" : at >= 90 ? "bg-destructive" : at >= 80 ? "bg-casuro-yellow" : "bg-(--going)")} style={{ width: `${at}%` }} />
    </span>
  );
}

/** A figure with its name over it, in a card of its own. Side by side in a <Figures>. */
export const Figures = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">{children}</div>;
export function Figure({ label, value, more, corner, children }: { label: string; value: ReactNode; /** Beside the figure. */ more?: ReactNode; corner?: ReactNode; children?: ReactNode }) {
  return (
    <div className={cn(card, "px-4 py-3")}>
      <div className="flex min-h-5 items-center justify-between gap-2 text-xs text-muted-foreground"><span className="truncate">{label}</span>{corner}</div>
      <div className="mt-1 flex items-baseline gap-2"><span className="text-[22px] leading-7 font-semibold tracking-[-0.02em] tabular-nums">{value}</span>{more && <span className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">{more}</span>}</div>
      {children && <div className="mt-2">{children}</div>}
    </div>
  );
}

/** A table inside a <Section>. A column's `className` sets its side and its width. Rows are <tr className={trClass}> of <td className={tdClass}>. */
export const trClass = "transition-colors hover:bg-tint/6", tdClass = "h-9 px-2 py-1 first:pl-4 last:pr-4";
export function Table({ label, head, children }: { label: string; head: { name: string; className?: string; /** Only for a screen reader. */ hidden?: boolean }[]; children: ReactNode }) {
  return (
    <div className="-mx-4 overflow-x-auto">
      <table aria-label={label} className="w-full border-collapse text-left">
        <thead><tr className="border-b border-border text-xs text-muted-foreground">{head.map((h) => <th key={h.name} scope="col" className={cn("h-8 px-2 font-medium whitespace-nowrap first:pl-4 last:pr-4", h.className)}>{h.hidden ? <span className="sr-only">{h.name}</span> : h.name}</th>)}</tr></thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}

/** In a card with nothing in it: a few words, and what to do about it. */
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="flex flex-col items-center gap-2 py-6 text-center text-muted-foreground"><p>{children}</p>{action}</div>;
}
/** Rows that are on their way. */
export function Loading({ rows = 3 }: { rows?: number }) {
  return <>{Array.from({ length: rows }, (_, i) => <div key={i} role={i ? undefined : "status"} aria-label={i ? undefined : "Loading"} className="flex min-h-11 items-center justify-between"><span className="h-2.5 rounded-full bg-tint/12 motion-safe:animate-pulse" style={{ width: `${[34, 26, 40, 30][i % 4]}%` }} /><span className="h-2.5 w-12 rounded-full bg-tint/12 motion-safe:animate-pulse" /></div>)}</>;
}
/** What went wrong, in words, and another try. */
export function Trouble({ words, onRetry }: { words: string; onRetry?: () => void }) {
  return <Empty action={onRetry && <Button kind="quiet" small onClick={onRetry}>Try again</Button>}><span role="alert" data-selectable>{words}</span></Empty>;
}
