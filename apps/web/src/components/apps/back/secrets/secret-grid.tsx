"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { ArrowsClockwise } from "@phosphor-icons/react/dist/ssr/ArrowsClockwise";
import { Check } from "@phosphor-icons/react/dist/ssr/Check";
import { Copy } from "@phosphor-icons/react/dist/ssr/Copy";
import { Eye } from "@phosphor-icons/react/dist/ssr/Eye";
import { EyeSlash } from "@phosphor-icons/react/dist/ssr/EyeSlash";
import { GearSix } from "@phosphor-icons/react/dist/ssr/GearSix";
import { LockSimple } from "@phosphor-icons/react/dist/ssr/LockSimple";
import { PencilSimple } from "@phosphor-icons/react/dist/ssr/PencilSimple";
import { Trash } from "@phosphor-icons/react/dist/ssr/Trash";
import { X } from "@phosphor-icons/react/dist/ssr/X";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { normalizeSecretName } from "@/components/apps/logic";
import { parseEnvText, type EnvEntry, type SecretDraft } from "@/components/apps/secret-drafts";
import type { AppSecret, AppSpace } from "@/components/apps/types";
import { cn } from "@/lib/utils";
import { SLAB, SLAB_ROW } from "@/components/brand/corners";
import { PRODUCT_NAME } from "@/lib/site";

// The secrets as one grid: a key per row, its preview and live values side
// by side, so a key set in one space and not the other shows at a glance.
// Below 42rem of the view's own width the two values sit under the key.

export const SPACES: { space: AppSpace; label: string }[] = [
  { space: "preview", label: "Preview" },
  { space: "live", label: "Live" },
];

/** One row's three parts: the key, then each space's cell. */
const ROW = "grid grid-cols-2 gap-x-6 gap-y-2 px-3 py-2 @2xl:grid-cols-[minmax(0,1fr)_190px_190px] @2xl:items-center";

/**
 * The table's slab, as Casuro's other tables are drawn (Settings > Models):
 * one muted fill, no lines, a row lighting up under the pointer.
 */
export function GridCard({ children }: { children: ReactNode }) {
  return <div className={cn(SLAB, "bg-casuro-muted px-2 py-1 text-[13px]")}>{children}</div>;
}

/** The column names, shown only when the columns are side by side. */
export function GridHead({ first }: { first: string }) {
  return (
    <div
      className={cn(
        ROW,
        "hidden py-2.5 text-[10px] font-medium tracking-[0.1em] text-muted-foreground uppercase @2xl:grid",
      )}
    >
      <span>{first}</span>
      {SPACES.map(({ space, label }) => (
        <span key={space}>{label}</span>
      ))}
    </div>
  );
}

/** A key's row: its name and what it is for, then one cell per space. */
export function GridRow({
  name,
  purpose,
  cells,
}: {
  name: string;
  purpose?: string | null;
  cells: Record<AppSpace, ReactNode>;
}) {
  return (
    <div className={cn(ROW, SLAB_ROW, "transition-colors hover:bg-background/60")}>
      <div className="col-span-2 min-w-0 @2xl:col-span-1">
        <div title={purpose ?? undefined} className="truncate font-mono text-[12px] text-casuro-dark">
          {name}
        </div>
      </div>
      {SPACES.map(({ space, label }) => (
        <div key={space} className="min-w-0">
          <div className="mb-1 text-[11px] text-casuro-dark/55 @2xl:hidden">{label}</div>
          {cells[space]}
        </div>
      ))}
    </div>
  );
}

/** Where a key goes from this space, in a few words; the full sentence is its title. */
export type Route = { short: string; full: string; locked: boolean } | null;

// Every cell is one line of the same height: what is there on the left,
// what can be done about it on the right, as a quiet icon. So a column of
// cells lines up whatever each one holds.
const CELL = "flex min-h-7 min-w-0 items-center gap-1";
const CELL_ACTION =
  "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-casuro-dark/55 outline-hidden transition-colors hover:bg-background hover:text-casuro-dark focus-visible:ring-1 focus-visible:ring-casuro-dark/20";

const MENU_ITEM = "h-7 cursor-pointer gap-2 rounded-md px-2 text-[13px] text-casuro-dark";

/**
 * A cell's one action: a gear opening what can be done with the value.
 * View and Copy only when there is a value to see; Delete only when there
 * is one to remove.
 */
function CellMenu({
  name,
  shown,
  onView,
  onCopy,
  onEdit,
  onDelete,
}: {
  name: string;
  shown?: boolean;
  onView?: () => void;
  onCopy?: () => void;
  onEdit: () => void;
  onDelete?: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={cn(CELL_ACTION, "data-[state=open]:bg-background data-[state=open]:text-casuro-dark")} aria-label={`${name} options`} title="Options">
          <GearSix className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={4} className="w-36 min-w-0 rounded-xl p-1">
        {onView && (
          <DropdownMenuItem className={MENU_ITEM} onSelect={onView}>
            {shown ? <EyeSlash className="size-3.5" /> : <Eye className="size-3.5" />}
            {shown ? "Hide" : "View"}
          </DropdownMenuItem>
        )}
        {onCopy && (
          <DropdownMenuItem className={MENU_ITEM} onSelect={onCopy}>
            <Copy className="size-3.5" />
            Copy
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className={MENU_ITEM} onSelect={onEdit}>
          <PencilSimple className="size-3.5" />
          Edit
        </DropdownMenuItem>
        {onDelete && (
          <>
            <DropdownMenuSeparator className="mx-1" />
            <DropdownMenuItem className={cn(MENU_ITEM, "text-destructive focus:text-destructive")} onSelect={onDelete}>
              <Trash className="size-3.5" />
              Delete
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A value the owner has set, behind its gear: View, Copy, Edit, Delete. The
 * value is fetched only when View or Copy asks for it, and View's copy is
 * dropped again on Hide.
 */
export function SetCell({
  secret,
  route,
  held,
  onReveal,
  onReplace,
  onDelete,
}: {
  secret: AppSecret;
  route: Route;
  /** Set while the app does not get the key: it now goes to `host` (null: into the app itself), which waits for a yes. */
  held: { host: string | null; busy: boolean; onAllow: () => void } | null;
  onReveal: () => Promise<string | null>;
  onReplace: () => void;
  onDelete: () => void;
}) {
  const at = new Date(secret.updatedAt);
  const [shown, setShown] = useState<string | null>(null);
  const view = async () => {
    if (shown !== null) return setShown(null);
    setShown(await onReveal());
  };
  const copy = async () => {
    const value = shown ?? (await onReveal());
    if (value === null) return;
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${secret.name} copied`);
    } catch {
      toast.error("Could not copy it.");
    }
  };
  return (
    <div className={CELL}>
      {shown !== null ? (
        <span
          title={shown}
          className="min-w-0 flex-1 truncate font-mono text-[12px] text-casuro-dark select-all animate-in duration-150 fade-in-0"
        >
          {shown}
        </span>
      ) : held ? (
        <button
          type="button"
          disabled={held.busy}
          onClick={held.onAllow}
          title={
            held.host
              ? `Not used: the app now sends this key to ${held.host}. Allow it, or delete the key`
              : "Not used: the app now holds this key itself. Allow it, or delete the key"
          }
          // The whole host, never cut: its end says whose it is (api.stripe.com.evil.example).
          className={cn("min-w-0 flex-1 cursor-pointer rounded-md text-left wrap-anywhere text-[12px] font-medium text-casuro-dark underline decoration-casuro-dark/25 underline-offset-2 hover:decoration-casuro-dark/60 disabled:cursor-default disabled:opacity-40", FOCUS)}
        >
          {held.host ? `Allow ${held.host}` : "Let the app hold it"}
        </button>
      ) : (
        <span
          // When it was set, and where it goes, for whoever wants to know.
          title={[`Updated ${at.toLocaleString()}`, route?.full].filter(Boolean).join(". ")}
          className="flex min-w-0 flex-1 items-center gap-1.5 font-mono text-[13px] tracking-widest text-casuro-dark/55"
          aria-label="Set"
        >
          ••••••
          {route?.locked && <LockSimple className="size-3 shrink-0" weight="regular" aria-hidden />}
        </span>
      )}
      <CellMenu
        name={secret.name}
        shown={shown !== null}
        onView={() => void view()}
        onCopy={() => void copy()}
        onEdit={onReplace}
        onDelete={onDelete}
      />
    </div>
  );
}

/** No value in this space. One the app reads says Not set; any other is just empty. Its gear only edits. */
export function EmptyCell({
  name,
  needed,
  route,
  onAdd,
}: {
  name: string;
  needed: boolean;
  route: Route;
  onAdd: () => void;
}) {
  return (
    <div className={CELL}>
      <span
        title={needed ? route?.full : undefined}
        className={cn("min-w-0 flex-1 truncate text-[12px]", needed ? "text-casuro-dark" : "text-casuro-dark/30")}
      >
        {needed ? "Not set" : "-"}
      </span>
      <CellMenu name={name} onEdit={onAdd} />
    </div>
  );
}

/** A value Casuro sets: present or not, never the owner's to change. */
export function PlatformCell({ present, action }: { present: boolean; action?: ReactNode }) {
  return (
    <div className={CELL}>
      <span className={cn("min-w-0 flex-1 truncate text-[12px]", present ? "text-casuro-dark/55" : "text-casuro-dark/30")}>
        {present ? `Set by ${PRODUCT_NAME}` : "-"}
      </span>
      {action}
    </div>
  );
}

/** Rotate a space's platform token. */
export function RotateButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className={CELL_ACTION} onClick={onClick} aria-label="Rotate the token" title="Rotate">
      <ArrowsClockwise className="size-3.5" />
    </button>
  );
}

// Password managers fill and offer to save password fields; an API key is
// neither a login nor a password to generate. These tell the common ones
// (1Password, LastPass, Bitwarden, Dashlane) to leave the field alone.
const NO_PASSWORD_MANAGER = {
  autoComplete: "off",
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
} as const;

// A field's focus is one quiet hairline, drawn as a 1px shadow so nothing
// moves: the same on every field of the page.
const FOCUS = "outline-hidden focus-visible:ring-1 focus-visible:ring-casuro-dark/20";
const FIELD = cn(
  "h-7 w-full min-w-0 rounded-md bg-background px-2 font-mono text-[12px] text-casuro-dark placeholder:font-sans placeholder:text-casuro-dark/40 read-only:text-casuro-dark/55",
  FOCUS,
);
const ICON_BUTTON = cn(
  "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-default disabled:opacity-40",
  FOCUS,
);

/**
 * A secret's value as it is typed: masked without being a password field,
 * which is what draws password managers. The eye at its right edge shows
 * what has been typed here as plain text.
 */
function ValueField({
  value,
  onChange,
  label,
  autoFocus,
  onEnter,
  onEscape,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  autoFocus?: boolean;
  onEnter: () => void;
  onEscape: () => void;
}) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeSlash : Eye;
  return (
    <div className="relative min-w-0 flex-1">
      <input
        {...NO_PASSWORD_MANAGER}
        type="text"
        aria-label={label}
        placeholder="Value"
        autoFocus={autoFocus}
        spellCheck={false}
        style={shown ? undefined : ({ WebkitTextSecurity: "disc" } as CSSProperties)}
        className={cn(FIELD, "pr-7")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onEnter();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onEscape();
          }
        }}
      />
      <button
        // Out of the Tab order: Tab moves from one value to the next.
        tabIndex={-1}
        type="button"
        aria-label={`Show ${label}`}
        aria-pressed={shown}
        title={shown ? "Hide" : "Show"}
        // Clicking it leaves the caret in the field.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setShown((v) => !v)}
        className={cn(
          "absolute inset-y-0 right-0 flex w-7 cursor-pointer items-center justify-center rounded-md text-casuro-dark/40 transition-colors hover:text-casuro-dark",
          FOCUS,
        )}
      >
        <Icon className="size-3.5" />
      </button>
    </div>
  );
}

/**
 * A value being typed in its own cell, for a key that already has a row:
 * Enter or the tick saves it, Escape or the cross puts the cell back.
 */
export function EditCell({
  label,
  busy,
  onSave,
  onCancel,
}: {
  label: string;
  busy: boolean;
  onSave: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState("");
  const save = () => {
    if (value && !busy) onSave(value);
  };
  return (
    <div className={CELL}>
      <ValueField value={value} onChange={setValue} label={label} autoFocus onEnter={save} onEscape={onCancel} />
      <button
        type="button"
        onClick={save}
        disabled={!value || busy}
        aria-label="Save"
        title="Save"
        className={cn(ICON_BUTTON, "bg-casuro-dark text-casuro-dark-foreground")}
      >
        <Check className="size-3.5" weight="bold" />
      </button>
      <button
        type="button"
        onClick={onCancel}
        disabled={busy}
        aria-label="Cancel"
        title="Cancel"
        className={cn(ICON_BUTTON, "text-casuro-dark/55 hover:bg-background hover:text-casuro-dark")}
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** The id of the new rows' form, so Save and Cancel can sit above the table and still belong to it. */
export const DRAFT_FORM = "new-secrets";

/** The id of a new row's name field, so Save can take the owner to the first row that is wrong. */
export function draftNameId(id: string): string {
  return `secret-draft-${id}`;
}

/**
 * The new secrets, as rows of the table they will join. It is one form:
 * Enter in any field saves them all, and so does the Save button above the
 * table, which is its submit button; Escape drops them all.
 */
export function DraftForm({
  children,
  onSave,
  onCancel,
}: {
  children: ReactNode;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      id={DRAFT_FORM}
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
    >
      {children}
    </form>
  );
}

/**
 * One new secret: its name, and a value for either space or both, each
 * field as wide as its column, and a cross that drops the row. Pasting
 * several NAME=value lines (a .env) into the name makes a row of each.
 */
export function DraftRow({
  draft,
  problem,
  autoFocus,
  onChange,
  onPaste,
  onRemove,
  onSave,
  onCancel,
}: {
  draft: SecretDraft;
  /** What is wrong with it, once Save has been tried. */
  problem: string | null;
  autoFocus: boolean;
  onChange: (draft: SecretDraft) => void;
  /** Lines pasted into the name, when the text held any NAME=value line. */
  onPaste: (entries: EnvEntry[]) => void;
  onRemove: () => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  // Saved as the app will read it: capitals, digits and underscores.
  const name = normalizeSecretName(draft.name);
  return (
    // A new row eases in where it opens instead of popping.
    <div className={cn(ROW, "animate-in duration-200 fade-in-0 slide-in-from-top-1")}>
      <div className="col-span-2 min-w-0 @2xl:col-span-1">
        <div className="flex items-center gap-1">
          <input
            {...NO_PASSWORD_MANAGER}
            id={draftNameId(draft.id)}
            type="text"
            aria-label="Secret name"
            aria-invalid={problem ? true : undefined}
            placeholder="STRIPE_SECRET_KEY"
            autoFocus={autoFocus}
            readOnly={draft.existing}
            spellCheck={false}
            className={FIELD}
            value={draft.name}
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
            onPaste={(e) => {
              const entries = parseEnvText(e.clipboardData.getData("text"));
              if (entries.length === 0) return;
              e.preventDefault();
              onPaste(entries);
            }}
          />
          {/* Out of the Tab order, as the eye is: Tab goes from the name
              straight to its values. Escape drops every new row. */}
          <button
            type="button"
            tabIndex={-1}
            onClick={onRemove}
            aria-label={`Remove ${name || "this secret"}`}
            title="Remove"
            className={cn(ICON_BUTTON, "text-casuro-dark/55 hover:bg-background hover:text-casuro-dark")}
          >
            <X className="size-3.5" />
          </button>
        </div>
        {problem ? (
          <p className="mt-1 text-[11px] text-destructive">{problem}</p>
        ) : name && name !== draft.name ? (
          <p className="mt-1 text-[11px] text-casuro-dark/55">Saved as {name}</p>
        ) : null}
      </div>
      {SPACES.map(({ space, label }) => (
        <div key={space} className="min-w-0 self-start">
          <div className="mb-1 text-[11px] text-casuro-dark/55 @2xl:hidden">{label}</div>
          <ValueField
            value={draft.values[space]}
            onChange={(value) => onChange({ ...draft, values: { ...draft.values, [space]: value } })}
            label={`${name || "new secret"}, ${space} value`}
            onEnter={onSave}
            onEscape={onCancel}
          />
        </div>
      ))}
    </div>
  );
}
