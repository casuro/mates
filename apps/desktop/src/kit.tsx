import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode, type RefObject } from "react";
import { Check, Command, Return, X } from "./icons";
import { cn, useCover } from "./lib";
import type { Agent } from "./types";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

// The button, field, switch and menu are ported from Orca (MIT, see THIRD_PARTY_NOTICES.md): src/renderer/src/components/ui.
const ring = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** 28 px, or 24 in a row or a panel. */
export function Button({ kind = "main", small, className, ...props }: ButtonProps & { kind?: "main" | "quiet" | "plain" | "danger"; small?: boolean }) {
  return (
    <button type="button" {...props} className={cn(
      "inline-flex shrink-0 items-center justify-center rounded-md font-medium whitespace-nowrap transition-[color,background-color,opacity] disabled:pointer-events-none disabled:opacity-50", ring,
      small ? "h-6 gap-1 px-2 text-xs" : "h-7 gap-1.5 px-2.5 text-[13px]",
      kind === "main" && "bg-primary text-primary-foreground hover:bg-primary/90",
      kind === "quiet" && "bg-tint/8 text-secondary-foreground hover:bg-tint/14 dark:bg-tint/10",
      kind === "plain" && "text-muted-foreground hover:bg-tint/8 hover:text-accent-foreground",
      kind === "danger" && "bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive/60",
      className,
    )} />
  );
}

export const iconButton = cn("inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-tint/8 hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-expanded:bg-tint/8 aria-expanded:text-accent-foreground", ring);
export function IconButton({ label, className, children, ...props }: ButtonProps & { label: string }) {
  return <button type="button" aria-label={label} title={label} {...props} className={cn(iconButton, className)}>{children}</button>;
}

const field = "w-full min-w-0 appearance-none rounded-md border border-input bg-background px-2 text-[13px] text-foreground outline-none transition-[border-color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30";
export const inputClass = cn(field, "h-7");
/** A field that opens a list: what is chosen, and a mark at its end. */
export const fieldButton = cn(field, "flex h-8 items-center gap-2 px-3! text-left hover:bg-tint/5 aria-expanded:border-ring dark:hover:bg-input/50 [&>svg:last-child]:ml-auto");
export const areaClass = cn(field, "resize-none py-1");

export function Labelled({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1 block text-[12px] leading-4 text-casuro-dark/65">{label}</span>
      {children}
    </label>
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} onClick={() => onChange(!on)}
      className={cn("relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full p-0.5 transition-colors before:absolute before:-inset-1.5", ring, on ? "bg-foreground" : "bg-muted-foreground/30")}>
      <span className={cn("pointer-events-none block size-2.5 rounded-full bg-background shadow-sm transition-transform", on && "translate-x-2.5")} />
    </button>
  );
}

/** Beside the word of a dialog's main button. */
export const Keys = () => <span aria-hidden className="-mr-1 ml-0.5 flex h-[18px] items-center gap-[3px] rounded-[5px] border border-current/20 px-1.5 opacity-70"><Command size={10} /><Return size={11} /></span>;

/** A muted heading over some rows (the web's SidebarSectionLabel). */
export function Section({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={className}>
      <h2 className="flex h-7 items-center px-2 font-medium text-casuro-dark/70">{title}</h2>
      {children}
    </section>
  );
}
export const rowClass = "flex w-full items-center gap-2 rounded-lg px-2 text-left transition-colors duration-150 hover:bg-casuro-muted/60 aria-[current]:bg-casuro-muted";

/** Whose plan a mate runs on, by its maker's mark. */
export function PlanMark({ agent, size = 16 }: { agent: Agent; size?: number }) {
  return agent === "claude" ? (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden className="shrink-0">
      <path d="M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm4.132 9.959L8.453 7.687 6.205 13.48H10.7z" />
    </svg>
  ) : (
    <svg width={size} height={size} viewBox="0 0 256 260" fill="currentColor" aria-hidden className="shrink-0">
      <path d="M239.184 106.203a64.716 64.716 0 0 0-5.576-53.103C219.452 28.459 191 15.784 163.213 21.74A65.586 65.586 0 0 0 52.096 45.22a64.716 64.716 0 0 0-43.23 31.36c-14.31 24.602-11.061 55.634 8.033 76.74a64.665 64.665 0 0 0 5.525 53.102c14.174 24.65 42.644 37.324 70.446 31.36a64.72 64.72 0 0 0 48.754 21.744c28.481.025 53.714-18.361 62.414-45.481a64.767 64.767 0 0 0 43.229-31.36c14.137-24.558 10.875-55.423-8.083-76.483Zm-97.56 136.338a48.397 48.397 0 0 1-31.105-11.255l1.535-.87 51.67-29.825a8.595 8.595 0 0 0 4.247-7.367v-72.85l21.845 12.636c.218.111.37.32.409.563v60.367c-.056 26.818-21.783 48.545-48.601 48.601Zm-104.466-44.61a48.345 48.345 0 0 1-5.781-32.589l1.534.921 51.722 29.826a8.339 8.339 0 0 0 8.441 0l63.181-36.425v25.221a.87.87 0 0 1-.358.665l-52.335 30.184c-23.257 13.398-52.97 5.431-66.404-17.803ZM23.549 85.38a48.499 48.499 0 0 1 25.58-21.333v61.39a8.288 8.288 0 0 0 4.195 7.316l62.874 36.272-21.845 12.636a.819.819 0 0 1-.767 0L41.353 151.53c-23.211-13.454-31.171-43.144-17.804-66.405v.256Zm179.466 41.695-63.08-36.63L161.73 77.86a.819.819 0 0 1 .768 0l52.233 30.184a48.6 48.6 0 0 1-7.316 87.635v-61.391a8.544 8.544 0 0 0-4.4-7.213Zm21.742-32.69-1.535-.922-51.619-30.081a8.39 8.39 0 0 0-8.492 0L99.98 99.808V74.587a.716.716 0 0 1 .307-.665l52.233-30.133a48.652 48.652 0 0 1 72.236 50.391v.205ZM88.061 139.097l-21.845-12.585a.87.87 0 0 1-.41-.614V65.685a48.652 48.652 0 0 1 79.757-37.346l-1.535.87-51.67 29.825a8.595 8.595 0 0 0-4.246 7.367l-.051 72.697Zm11.868-25.58 28.138-16.217 28.188 16.218v32.434l-28.086 16.218-28.188-16.218-.052-32.434Z" />
    </svg>
  );
}

/** The browser's own modal dialog: it keeps the keyboard inside, and Escape closes it. Mounted while open. */
export function Dialog({ title, onClose, children, wide, form, bare, whole, over, mute }: { title: string; /** The title is heard, not seen: what is in it shows its own. */ mute?: boolean; /** Takes the place of the dialog it was opened from until it closes. */ over?: boolean; /** The title takes the lines it needs, and is not cut. */ whole?: boolean; onClose: () => void; children: ReactNode; wide?: boolean; /** For a form: it never scrolls as a whole, what is in it gives way. "large" for a long text, "compact" for a window of short rows. */ form?: boolean | "large" | "compact"; /** No title row, and near the top: for a list. */ bare?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useCover();
  useEffect(() => {
    const el = ref.current!, before = document.activeElement as HTMLElement | null;
    el.showModal();
    // Left alone the browser picks the first button, which is Close.
    (el.querySelector<HTMLElement>("[data-focus]") ?? el).focus();
    return () => { el.close(); before?.focus?.(); };
  }, []);
  const pressed = useRef(false);
  return (
    <dialog ref={ref} tabIndex={-1} data-over={over} {...(bare ? { "aria-label": title } : { "aria-labelledby": id })} onCancel={(e) => { if (e.target !== e.currentTarget) return; /* one inside it, or a file picker */ e.preventDefault(); onClose(); }}
      // Only a press that began and ended outside closes it, not a text selection dragged out of it.
      onMouseDown={(e) => { pressed.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (pressed.current && e.target === e.currentTarget) onClose(); }}
      className={cn("plain-focus appear visible w-[calc(100vw-48px)] has-[dialog[data-over]]:invisible border border-floating-border bg-popover shadow-floating text-casuro-dark [--quiet:var(--quiet-strong)] [--surface:var(--popover)]", form ? cn("m-auto max-h-[calc(100vh-32px)] rounded-[10px] open:flex", form === "large" ? "h-[680px] max-w-[760px]" : form === "compact" ? "max-w-[440px]" : "max-w-[480px]") : "max-h-[calc(100vh-48px)] rounded-xl", bare ? "mx-auto mt-[14vh] max-w-[400px]" : form ? "" : wide ? "m-auto max-w-[440px]" : "m-auto max-w-[340px]")}>
      {bare ? children : (
        <div className={form ? "flex min-h-0 min-w-0 flex-1 flex-col p-5" : "p-4"}>
          <h2 id={id} className={mute ? "sr-only" : cn("mb-3 shrink-0 pr-8 text-[15px] leading-5 font-medium", whole ? "[overflow-wrap:anywhere]" : "truncate")}>{title}</h2>
          <IconButton label="Close" onClick={onClose} className={cn("absolute", form ? "top-[18px] right-3.5" : "top-[13px] right-2.5")}><X size={16} /></IconButton>
          {children}
        </div>
      )}
    </dialog>
  );
}

export function Confirm({ title, yes, onYes, onClose, children }: { title: string; yes: string; onYes: () => Promise<unknown> | void; onClose: () => void; children?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog whole title={title} onClose={onClose}>
      {children}
      <div className="mt-4 flex justify-end gap-1">
        <Button kind="plain" onClick={onClose} data-focus>Cancel</Button>
        <Button kind="danger" disabled={busy} onClick={async () => { setBusy(true); try { await onYes(); } finally { setBusy(false); } }}>{yes}</Button>
      </div>
    </Dialog>
  );
}

export type MenuItem = { label: string; icon?: ReactNode; /** A word at its end, about its state. */ note?: string; /** A button of its own beside it, which leaves the list open. The right arrow goes to it. */ side?: ReactNode; checked?: boolean; disabled?: boolean; danger?: boolean; /** Drawn in amber: it takes a guard away. */ amber?: boolean; onPick: () => void } | { heading: string } | "line";
const TALLEST = 340, TILE = 52;
export const floating = "appear fixed z-30 rounded-[12px] border border-menu-border bg-popover text-popover-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_rgba(0,0,0,0.08)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]";

/** Shuts what lies over the window on a press outside `box`: also one on a native view or another app, or as what it hung on moves away. `shut` stays the same. */
export function useAway(open: boolean, box: RefObject<HTMLElement | null>, shut: () => void) {
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) shut(); };
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("blur", shut); window.addEventListener("resize", shut);
    return () => { document.removeEventListener("pointerdown", away, true); window.removeEventListener("blur", shut); window.removeEventListener("resize", shut); };
  }, [open, box, shut]);
}

/** In the top layer: a mask on a box around it, as a scrolling one has at its ends, would cut it too. */
export const onTop = (el: HTMLElement | null) => { if (el && !el.matches(":popover-open")) el.showPopover(); };

/** A button and the list it opens, placed on the window so that no scrolling box cuts it. */
export function Menu({ trigger, label, items, align = "left", covering = true, find, dots, as, foot, begun, width, className }: {
  trigger: ReactNode; label: string; items: MenuItem[]; align?: "left" | "right" | "beside"; /** False for one that can never lie over a live page. */ covering?: boolean; /** Puts a search field over a long list, with these words. */ find?: string; /** Wide, with a dot before the chosen one in place of a tick after it. */ dots?: boolean; /** "field": as wide as its button, for one of a form. "tiles": the icons alone, four in a row. */ as?: "field" | "tiles"; /** Opens by itself, as soon as it is there. */ begun?: boolean; /** Of the list, where its own is too narrow. */ width?: number; /** One more thing to do, under the tiles. */ foot?: { label: string; icon: ReactNode; onPick: () => void }[]; className?: string;
}) {
  const [at, setAt] = useState<CSSProperties | null>(null), open = at !== null, [sought, setSought] = useState("");
  const words = sought.trim().toLowerCase(), shown = words ? items.filter((i) => typeof i === "object" && "label" in i && i.label.toLowerCase().includes(words)) : items;
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), away = useCallback(() => setAt(null), []);
  useCover(open && covering);
  useAway(open, box, away);
  const show = () => {
    setSought("");
    const r = button.current!.getBoundingClientRect(), WIDE = width ?? (dots ? 288 : as === "field" ? Math.max(r.width, 200) : as === "tiles" ? 4 * TILE + 14 : items.some((i) => typeof i === "object" && "heading" in i) ? 240 : 184);
    const tall = as === "tiles" ? Math.ceil(items.length / 4) * TILE + 14 + (foot ? 39 : 0) : Math.min(TALLEST, (find ? 48 : 14) + items.reduce((n, i) => n + (i === "line" ? 9 : "heading" in i ? 24 : 26), 0));
    const up = { bottom: window.innerHeight - r.top + 4 }, down = { top: r.bottom + 4 };
    setAt(align === "beside" ? { width: WIDE, left: r.right + 12, bottom: window.innerHeight - r.bottom } : {
      width: WIDE, left: Math.max(8, Math.min(align === "right" ? r.right - WIDE : r.left, window.innerWidth - WIDE - 8)),
      ...(r.bottom + 4 + tall > window.innerHeight - 8 && r.top > tall ? up : down),
    });
  };
  useEffect(() => { if (begun) button.current!.click(); }, [begun]);
  useEffect(() => {
    if (open) (as && box.current?.querySelector<HTMLElement>("[role=menu] [aria-checked=true]") || box.current?.querySelector<HTMLElement>("[role=menu] input, [role^=menuitem]:not(:disabled)"))?.focus();
  }, [open, as]);
  const shut = (then?: () => void) => { setAt(null); button.current?.focus(); then?.(); };
  return (
    <div ref={box} className="flex min-w-0" onWheel={(e) => { if (open && !(e.target as Element).closest("[role=menu]")) setAt(null); }} onKeyDown={(e) => {
      if (!open) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); return; }
      if (e.key === "Tab") { setAt(null); return; }
      const rows = [...box.current!.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)")];
      const now = document.activeElement as HTMLElement, line = now.closest("[data-row]");
      const beside = line && (e.key === "ArrowRight" ? line.querySelector<HTMLElement>("button:not([role])") : e.key === "ArrowLeft" ? line.querySelector<HTMLElement>("[role]") : null);
      if (beside) { e.preventDefault(); beside.focus(); return; }
      const on = rows.findIndex((r) => r === now || (!!line && r.parentElement === line)), typing = e.target instanceof HTMLInputElement;
      const row = as === "tiles", next = e.key === "ArrowDown" || (row && e.key === "ArrowRight"), last = e.key === "ArrowUp" || (row && e.key === "ArrowLeft");
      const to = next ? on + 1 : last ? Math.max(on, 0) - 1 : typing ? null : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : null;
      if (to !== null) { e.preventDefault(); rows[(to + rows.length) % rows.length]?.focus(); }
    }}>
      <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => (open ? setAt(null) : show())}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); e.stopPropagation(); show(); } }}
        className={className ?? iconButton}>{trigger}</button>
      {at && (
        <div ref={onTop} popover="manual" role="menu" aria-label={label} style={{ ...at, maxHeight: TALLEST }} className={cn(floating, "inset-auto m-0 overflow-y-auto overscroll-contain", as === "field" ? "p-1" : "p-[6px]", as === "tiles" && "grid grid-cols-4")}>
          {find && (
            <div className="sticky -top-[6px] z-10 -mx-[6px] -mt-[6px] mb-1 border-b border-line bg-popover px-[6px]">
              <input aria-label={find} placeholder={find} value={sought} onChange={(e) => setSought(e.target.value)} spellCheck={false} className="plain-focus h-8 w-full bg-transparent px-2.5 text-[13px] placeholder:text-muted-foreground"
                onKeyDown={(e) => { if (e.key !== "Enter" || e.nativeEvent.isComposing) return; e.preventDefault(); const first = shown.find((i) => typeof i === "object" && "label" in i && !i.disabled); if (words && first) shut((first as { onPick: () => void }).onPick); }} />
            </div>
          )}
          {words && !shown.length && <p className="px-2.5 py-[5px] text-[13px] leading-4 text-muted-foreground">Nothing found</p>}
          {shown.map((item, i) => item === "line" ? <div key={i} role="separator" className="mx-2.5 my-1 h-px bg-line" />
            : "heading" in item ? <p key={i} className="px-2.5 pt-1 text-xs leading-5 text-muted-foreground">{item.heading}</p> : as === "tiles" ? (
            <button key={i} type="button" role="menuitemradio" aria-checked={!!item.checked} aria-label={item.label} title={item.label} tabIndex={-1} style={{ height: TILE }} onClick={() => shut(item.onPick)}
              className={cn("plain-focus flex items-center justify-center rounded-[14px] hover:bg-tint/10 focus:bg-tint/10 dark:hover:bg-tint/14 dark:focus:bg-tint/14", item.checked && "ring-[1.5px] ring-foreground ring-inset")}>{item.icon}</button>
          ) : (
            <div key={i} data-row className="flex items-center gap-0.5">
            <button type="button" role={item.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={item.checked} disabled={item.disabled} tabIndex={-1} onClick={() => shut(item.onPick)}
              className={cn("plain-focus flex min-w-0 flex-1 items-center rounded-md py-[5px] text-left text-[13px] leading-4 disabled:pointer-events-none disabled:opacity-40 [&_svg]:stroke-[1.5]", as === "field" ? "gap-[7px] px-[7px]" : "gap-2 px-2.5", item.danger ? "text-destructive hover:bg-destructive/10 focus:bg-destructive/10 dark:hover:bg-destructive/20 dark:focus:bg-destructive/20" : "hover:bg-tint/10 focus:bg-tint/10 dark:hover:bg-tint/14 dark:focus:bg-tint/14", !item.danger && !item.amber && !dots && "[&_svg]:text-muted-foreground", item.amber && "text-[light-dark(#8f640a,#eab308)]")}>
              {dots && <span aria-hidden className="flex w-4 shrink-0 justify-center">{item.checked && <span className="size-[7px] rounded-full bg-foreground" />}</span>}
              {item.icon && <span className="flex size-4 shrink-0 items-center justify-center">{item.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.note && <span className="shrink-0 text-xs text-muted-foreground">{item.note}</span>}
              {item.checked && !dots && <Check size={14} className="shrink-0" />}
            </button>
              {item.side}
            </div>
          ))}
          {foot && (
            <div className="col-span-4 -mx-[6px] mt-1 flex gap-1 border-t border-line px-[6px] pt-[6px]">
              {foot.map((f) => <button key={f.label} type="button" role="menuitem" tabIndex={-1} onClick={() => shut(f.onPick)} className="plain-focus flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md text-[13px] font-medium hover:bg-tint/10 focus:bg-tint/10 dark:hover:bg-tint/14 dark:focus:bg-tint/14">{f.icon}{f.label}</button>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const Count = ({ n, className }: { n: number; className?: string }) => <span className={cn("flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-casuro-orange px-1 text-[11px] leading-none font-medium text-casuro-night tabular-nums", className)}>{n}</span>;

/** A few choices in one pill. */
export function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string; icon?: ReactNode; disabled?: boolean }[]; onChange: (v: T) => void }) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className="flex w-fit rounded-md bg-tint/8 p-0.5">
      {options.map((o) => (
        <label key={o.id} className={cn("flex h-6 cursor-pointer items-center gap-1.5 rounded-sm px-2 transition-colors duration-150 has-[:disabled]:cursor-default has-[:disabled]:opacity-40 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-casuro-blue", value === o.id ? "bg-background dark:bg-accent" : "text-casuro-dark/65 hover:text-casuro-dark")}>
          <input type="radio" name={name} className="sr-only" checked={value === o.id} disabled={o.disabled} onChange={() => onChange(o.id)} />
          {o.icon}{o.label}
        </label>
      ))}
    </div>
  );
}
