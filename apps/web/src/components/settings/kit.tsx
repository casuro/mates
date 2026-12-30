import type { ReactNode } from "react";
import { MagnifyingGlass } from "@phosphor-icons/react/ssr";
import { Input } from "@/components/ui/input";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import { NotificationBell } from "@/components/ui/notification-bell";
import { cn } from "@/lib/utils";
import { SLAB } from "@/components/brand/corners";

// How every Settings page is drawn: its
// name in the bar at the top, then cards of rows under small grey labels.
// Type is in px: the root font is 108%, and these sizes are exact.

/** Every Settings page is this wide, so nothing shifts between them. */
const PAGE_WIDTH = "max-w-[960px]";

export function SettingsPage({
  title,
  actions,
  children,
}: {
  /** The page's name, in the bar at the top as on every other page of the app. */
  title: string;
  /** The page's one primary action, at the right of the bar. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 bg-background px-4 pr-6">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
        <h1 className="text-sm font-medium text-casuro-dark">{title}</h1>
        <div className="ml-auto flex items-center gap-2">
          {actions}
          <NotificationBell />
        </div>
      </header>
      <div className={cn("mx-auto w-full space-y-7 px-6 pt-4 pb-16", PAGE_WIDTH)}>{children}</div>
    </div>
  );
}

/**
 * A small grey label over what belongs together. No line of explanation
 * under it: a section that needs one is named wrong.
 */
export function SettingsSection({
  label,
  actions,
  children,
  className,
}: {
  label?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      {(label || actions) && (
        <div className="mb-2 flex min-h-7 items-center justify-between gap-3 px-0.5">
          {label && <h2 className="min-w-0 text-[13px] leading-5 font-medium text-casuro-dark/55">{label}</h2>}
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** White, one hairline; rows inside are divided by hairlines. */
export function SettingsCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("divide-y divide-casuro-dark/8 overflow-hidden rounded-xl border border-casuro-dark/10 bg-background", className)}>
      {children}
    </div>
  );
}

/** One setting: what it is on the left, its one control on the right. */
export function SettingsRow({
  title,
  description,
  icon,
  media,
  children,
  stacked,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  /** A picture in place of the icon (a mascot, a logo), at its own size. */
  media?: ReactNode;
  /** The control. */
  children?: ReactNode;
  /** The control under the text, for one too wide to sit beside it. */
  stacked?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex gap-4 px-4 py-3.5", stacked ? "flex-col" : "items-center justify-between", className)}>
      <div className="flex min-w-0 items-start gap-3">
        {media && <span className="flex shrink-0 items-center justify-center">{media}</span>}
        {icon && <span className="mt-0.5 shrink-0 text-casuro-dark/70 [&>svg]:size-[18px]">{icon}</span>}
        <div className="min-w-0">
          <div className="text-[14px] leading-5 font-medium text-casuro-dark">{title}</div>
          {description && <div className="mt-0.5 text-[13px] leading-5 text-casuro-dark/55">{description}</div>}
        </div>
      </div>
      {children && <div className={cn("flex items-center gap-2", stacked ? "" : "shrink-0")}>{children}</div>}
    </div>
  );
}

/** The quiet line for an empty list or a page a person may only read. */
export function SettingsNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-xl border border-casuro-dark/10 bg-background px-4 py-6 text-center text-[13px] leading-5 text-casuro-dark/55", className)}>
      {children}
    </div>
  );
}

/** Says, once, at the top of a page, that an admin changes what is on it. */
export function SettingsReadOnly({ what }: { what: string }) {
  return (
    <p className="-mt-3 text-[13px] leading-5 text-casuro-dark/55">
      Your admins manage {what}. You can see them here.
    </p>
  );
}

/** A figure and its caption: the answer a page opens with. */
export function SettingsStat({ label, value, caption }: { label: string; value: ReactNode; caption?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[13px] leading-5 text-casuro-dark/55">{label}</div>
      <div className="mt-1 text-[26px] leading-8 font-medium tracking-[-0.02em] text-casuro-dark tabular-nums">{value}</div>
      {caption && <div className="mt-0.5 text-[13px] leading-5 text-casuro-dark/55">{caption}</div>}
    </div>
  );
}

// Tables in Settings are Casuro's own: a soft tinted slab, a small
// uppercase header, and rows that lift to white under the pointer. Shared
// so every list reads the same.
export const TABLE_SLAB = `overflow-x-auto ${SLAB} bg-casuro-muted px-2 py-1`;
export const TABLE = "w-full text-[13px]";
export const TABLE_HEAD_ROW = "text-left text-[10px] font-medium tracking-[0.1em] text-muted-foreground uppercase";
export const TABLE_TH = "px-3 py-2.5 font-medium whitespace-nowrap";
export const TABLE_ROW = "align-top transition-colors hover:bg-background/60";
export const TABLE_TD = "px-3 py-2.5";

/**
 * The search field over a list: a soft pill with the glass in it, the
 * same on every page.
 */
export function SettingsSearch({
  value,
  onChange,
  placeholder = "Search",
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** What is being searched, for a screen reader. */
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        className="h-9 w-[220px] rounded-full border-transparent bg-casuro-muted pr-3 pl-9 text-[13px] shadow-none focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-casuro-dark/15"
      />
      <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-3.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}

/** A quiet button in a list's toolbar or a row. */
export const QUIET_BUTTON =
  "h-8 rounded-lg border border-casuro-dark/10 bg-background px-3 text-[13px] font-medium text-casuro-dark shadow-none hover:bg-casuro-muted";
