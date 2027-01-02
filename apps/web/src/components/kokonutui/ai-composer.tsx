"use client";

/**
 * @author: @kokonutui
 * @description: AI Composer
 * @version: 1.0.0
 * @date: 2026-12-06
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 *
 * Casuro's one message box, used everywhere something is asked or said.
 * Kept from Kokonut: the white card on a soft frame, the context bar on
 * the frame above the card with a chip for each thing the message brings,
 * "@" typed (or the @ key) offering what can be mentioned, mentions drawn
 * as tinted tokens by a backdrop under a see-through textarea, Backspace
 * taking a whole mention, files picked, dropped or pasted, ↑ in an empty
 * box bringing back the last message, and the Send key that shows
 * a new line's arrow while Shift is held.
 *
 * Changed for Casuro: what can be mentioned is the caller's, under any
 * trigger ("@" people and mates, "#" channels), each with its own face and
 * ink; the line on top is the caller's (`header`); the model menu gives
 * way to a slot for the AI Model Selector (`modelSelector`), shown only
 * where there are models to pick; who an ask goes to can be picked from a
 * pill (`targets`, from Casuro's AI Input Search), "/" opening it; a box
 * that waits on its request (`activity`) says what it is doing in a band
 * under the card; a message that did not go comes back to edit; the
 * frame is casuro-muted and the card flat, with no hints or token counts,
 * and it wears the brand tokens.
 */

import { ArrowUp, AtSign, Check, ChevronDown, CornerDownLeft, FileText, Plus, X } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { offers, tokenRanges, typingToken } from "@/lib/mentions";
import { cn } from "@/lib/utils";

/** Something a trigger can name: a person, a mate, a channel. */
export interface ComposerToken {
  id: string;
  /** What follows the trigger once picked, e.g. a name. */
  text: string;
  /** Drawn before the text in the menu and on its chip. */
  face?: ReactNode;
  /** A few words beside the text in the menu, e.g. "Your mate". */
  about?: string;
  /** Any CSS colour: the token is written in it. */
  ink?: string;
}

/** What one character offers: "@" members, "#" channels. */
export interface ComposerTrigger {
  char: string;
  /** Names the menu, for screen readers, e.g. "Mention someone". */
  label: string;
  tokens: readonly ComposerToken[];
}

/** Someone or something an ask can be sent to, picked from the pill. */
export interface ComposerTarget {
  id: string;
  /** Shown in the menu and on the pill. */
  label: string;
  /** Drawn at 16px before the label. */
  icon: ReactNode;
  /** What picking this one means: the band above the card, and in the menu. */
  hint?: string;
  /** Placeholder while this one is picked. */
  placeholder?: string;
  /** Any CSS colour. Tints the frame and the caret while this one is picked. */
  color?: string;
}

export interface ComposerMessage {
  text: string;
  files: File[];
  /** The picked target, when the box has a picker. */
  target: ComposerTarget | null;
}

export interface AIComposerProps {
  /** Hears of words that somebody else puts in the box, after what is there. The same function on every render. */
  onFill?: (take: (words: string) => void) => () => void;
  placeholder?: string;
  /** Names the field for screen readers. */
  label?: string;
  /**
   * Sends the message. With `activity`, the box waits for it: busy until
   * it settles, cleared when it resolves, kept when it throws. Without, the
   * box clears at once, and a message that resolves to false or throws
   * comes back to edit.
   */
  onSubmit: (message: ComposerMessage) => unknown;
  /** What can be mentioned, by trigger. Leave out for a box with none. */
  mentions?: readonly ComposerTrigger[];
  /** Who an ask can go to. Leave out for a box with no picker. */
  targets?: ComposerTarget[];
  /**
   * While nobody is picked: the pill's face (`label`, `icon`), what the band
   * above the card says happens then (`hint`), and what its key invites,
   * after "Use /" (`invite`, e.g. "to choose a mate").
   */
  anyTarget?: { label: string; icon: ReactNode; hint?: string; invite?: string };
  /** What the picker's menu is headed with, e.g. "Mates". */
  targetsLabel?: string;
  /** Draw a target's icon only in the menu, not on the pill and the band. */
  iconsInMenuOnly?: boolean;
  /** Told whenever the pick changes: the picked target's id, or null. */
  onTargetChange?: (id: string | null) => void;
  /** File types the box takes, as an input's `accept` (e.g. "image/*"). Leave out for none. */
  accept?: string;
  /** Drawn in the bar, e.g. the AI Model Selector. Leave out where no model is picked. */
  modelSelector?: ReactNode;
  /** A control of the caller's own beside Send, e.g. a mate's voice call. */
  beforeSend?: ReactNode;
  /** A line of the caller's own on the frame above the card. */
  header?: ReactNode;
  /** Names the header, so a different one fades in. */
  headerKey?: string;
  /** The box waits on its request and says this under the card meanwhile. */
  activity?: string;
  /** Room for three lines before the field grows, for a box that is the page's centre. */
  tall?: boolean;
  disabled?: boolean;
  /** Goes on the frame, e.g. for a tour to point at. */
  id?: string;
  className?: string;
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const EASE_OUT_CSS = "ease-[cubic-bezier(0.23,1,0.32,1)]";
/** How many options the mention menu offers at once. */
const MENU_LIMIT = 8;
/** How long the on-screen key stays down after Enter on the keyboard. */
const KEY_PRESS_MS = 140;
const ENDS_IN_SPACE = /\s$/;

interface Mention {
  start: number;
  end: number;
  char: string;
  token: ComposerToken;
}

/** Every mention in a text, across the box's triggers, in order and never overlapping. */
function findMentions(text: string, triggers: readonly ComposerTrigger[]): Mention[] {
  return triggers
    .flatMap((t) => tokenRanges(text, t.char, t.tokens).map((r) => ({ ...r, char: t.char })))
    .sort((a, b) => a.start - b.start)
    .filter((r, i, all) => i === 0 || r.start >= all[i - 1].end);
}

/** Each thing mentioned, once, in the order it first appears. */
function uniqueMentions(mentions: Mention[]) {
  const seen = new Set<string>();
  return mentions.filter((m) => {
    const key = `${m.char}${m.token.id}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** A token's tint: a share of its ink, or of the page's. */
const tintOf = (token: ComposerToken, amount: number) =>
  `color-mix(in srgb, ${token.ink ?? "var(--color-casuro-dark)"} ${amount}%, transparent)`;

/** The same test as an input's accept attribute. */
function matchesAccept(file: File, accept: string) {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept.split(",").some((raw) => {
    const rule = raw.trim().toLowerCase();
    if (rule.startsWith(".")) {
      return name.endsWith(rule);
    }
    if (rule.endsWith("/*")) {
      return type.startsWith(rule.slice(0, -1));
    }
    return rule !== "" && type === rule;
  });
}

const fileKey = (file: File) => `${file.name}-${file.size}-${file.lastModified}`;

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/**
 * Width of what an element holds, so its wrapper can animate to it rather
 * than snap when a label changes.
 */
function useContentWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState<number | "auto">("auto");
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      setWidth(entry.borderBoxSize[0].inlineSize);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * The message as it is seen: mentions drawn as tinted tokens. It sits under
 * a textarea with see-through text and sets the height, so the box grows
 * with what is written without measuring anything.
 */
function MessageBackdrop({ value, mentions }: { value: string; mentions: Mention[] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const mention of mentions) {
    if (mention.start > at) {
      parts.push(value.slice(at, mention.start));
    }
    const tint = tintOf(mention.token, 14);
    parts.push(
      <mark
        // A shadow pads the token without moving the text, so it stays
        // lined up with the caret in the textarea above it.
        className="rounded-[4px] [box-decoration-break:clone]"
        key={`${mention.start}-${mention.token.id}`}
        style={{
          color: mention.token.ink ?? "var(--color-casuro-dark)",
          backgroundColor: tint,
          boxShadow: `0 0 0 2px ${tint}`,
        }}
      >
        {value.slice(mention.start, mention.end)}
      </mark>
    );
    at = mention.end;
  }
  parts.push(value.slice(at));
  return (
    <>
      {parts}
      {/* Keeps a trailing new line one line tall. */}
      {"​"}
    </>
  );
}

function MentionMenu({
  id,
  label,
  options,
  activeIndex,
  onHover,
  onPick,
}: {
  id: string;
  label: string;
  options: ComposerToken[];
  activeIndex: number;
  onHover: (index: number) => void;
  onPick: (token: ComposerToken) => void;
}) {
  // Opened by typing, so it only fades: nothing travels between the
  // keystroke and the list.
  return (
    <motion.div
      animate={{ opacity: 1 }}
      className="absolute inset-x-0 bottom-full z-20 mb-2 rounded-2xl border border-casuro-dark/10 bg-background p-1 shadow-[0_8px_24px_-8px_rgb(0_0_0/0.18)]"
      exit={{ opacity: 0, transition: { duration: 0.08 } }}
      initial={{ opacity: 0 }}
      transition={{ duration: 0.12, ease: EASE_OUT }}
    >
      <div aria-label={label} id={id} role="listbox">
        {options.map((token, i) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: options are driven from the textarea with the arrow keys
          <div
            aria-selected={i === activeIndex}
            className={cn(
              "flex h-9 cursor-pointer items-center gap-2.5 rounded-xl px-2.5",
              i === activeIndex && "bg-casuro-muted"
            )}
            id={`${id}-${i}`}
            key={token.id}
            onClick={() => onPick(token)}
            onMouseDown={(e) => e.preventDefault()}
            onPointerMove={() => onHover(i)}
            role="option"
            tabIndex={-1}
          >
            <span className="flex size-6 shrink-0 items-center justify-center">{token.face}</span>
            <span className="shrink-0 truncate text-casuro-dark text-sm">{token.text}</span>
            {token.about && (
              <span className="min-w-0 flex-1 truncate text-casuro-dark/45 text-xs">{token.about}</span>
            )}
          </div>
        ))}
      </div>
    </motion.div>
  );
}

/** A file's face on its chip: the picture itself, or a page. */
function FileFace({ file }: { file: File }) {
  const isImage = file.type.startsWith("image/");
  const [preview, setPreview] = useState<string | null>(null);
  // Object URLs are made after mount and revoked on unmount, so a removed
  // chip doesn't keep its image in memory.
  useEffect(() => {
    if (!isImage) {
      return;
    }
    const url = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- an object URL is an outside resource this effect makes and revokes
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, isImage]);
  if (preview) {
    return (
      // biome-ignore lint/performance/noImgElement: object URL preview, nothing to optimise
      // eslint-disable-next-line @next/next/no-img-element -- an object URL preview, nothing for next/image to optimise
      <img alt="" className="size-4 rounded-[4px] object-cover" height={16} src={preview} width={16} />
    );
  }
  return <FileText aria-hidden="true" className="size-3.5 text-casuro-dark/60" />;
}

/** One thing the message brings, on the bar above the card. */
function ContextChip({ face, label, onRemove }: { face: ReactNode; label: string; onRemove: () => void }) {
  return (
    <motion.li
      animate={{ opacity: 1, filter: "blur(0px)", y: 0 }}
      className="flex h-7 shrink-0 items-center gap-1.5 rounded-lg bg-background pl-2 text-casuro-dark/75 text-xs"
      exit={{ opacity: 0, filter: "blur(2px)", transition: { duration: 0.12, ease: EASE_OUT } }}
      initial={{ opacity: 0, filter: "blur(2px)", y: 3 }}
      layout="position"
      transition={{ duration: 0.2, ease: EASE_OUT }}
    >
      <span className="flex size-4 shrink-0 items-center justify-center overflow-hidden [&>*]:max-h-4 [&>*]:max-w-4">
        {face}
      </span>
      <span className="max-w-36 truncate">{label}</span>
      <button
        aria-label={`Remove ${label}`}
        className="mr-0.5 flex size-6 cursor-pointer items-center justify-center rounded-md text-casuro-dark/35 outline-hidden transition-colors duration-150 hover:bg-casuro-muted hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/20"
        onClick={onRemove}
        type="button"
      >
        <X aria-hidden="true" className="size-3" />
      </button>
    </motion.li>
  );
}

/** Small key on the frame, so the band's button reads as part of the box. */
const frameKey = cn(
  "flex h-6 shrink-0 cursor-pointer items-center rounded-md bg-background px-2 font-medium text-[11px] text-casuro-dark outline-hidden ring-1 ring-casuro-dark/8",
  "transition-colors duration-150",
  EASE_OUT_CSS,
  "hover:bg-background/60 focus-visible:ring-2 focus-visible:ring-casuro-dark/20"
);

/**
 * The band above the card in a box with a picker: who the ask goes to and
 * what that means, and a key that opens the picker.
 */
function TargetBand({
  target,
  any,
  onOpen,
  plain,
}: {
  target: ComposerTarget | null;
  any: { label: string; icon: ReactNode; hint?: string; invite?: string };
  onOpen: () => void;
  plain?: boolean;
}) {
  const text = target ? (target.hint ?? target.label) : (any.hint ?? any.label);
  return (
    <div className="flex h-9 items-center gap-2 overflow-hidden pr-1.5 pl-3 text-xs">
      <span className="relative min-w-0 flex-1">
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            animate={{ opacity: 1, filter: "blur(0px)", y: 0 }}
            className="flex min-w-0 items-center gap-2"
            exit={{ opacity: 0, filter: "blur(2px)", y: -6 }}
            initial={{ opacity: 0, filter: "blur(2px)", y: 6 }}
            key={target?.id ?? "any"}
            transition={{ duration: 0.2, ease: EASE_OUT }}
          >
            {plain ? null : (
              <span className={cn("flex size-4 shrink-0 items-center justify-center", !target && "text-casuro-dark/40")}>
                {target?.icon ?? any.icon}
              </span>
            )}
            <span className="truncate text-casuro-dark/60">{text}</span>
          </motion.span>
        </AnimatePresence>
      </span>
      <button className={cn(frameKey, "gap-1.5")} onClick={onOpen} type="button">
        {target ? "Change" : "Use"}
        <kbd className="flex size-4 items-center justify-center rounded-[4px] bg-casuro-dark/[0.06] font-normal font-sans text-[10px] text-casuro-dark/50">
          /
        </kbd>
        {!target && any.invite}
      </button>
    </div>
  );
}

/**
 * Trigger and picked target in one pill: picking someone morphs the pill
 * into them (icon, name and an x) instead of adding a second chip.
 */
function TargetPill({
  targets,
  target,
  any,
  heading,
  open,
  onOpenChange,
  onSelect,
  onCloseAutoFocus,
  plain,
}: {
  plain?: boolean;
  targets: ComposerTarget[];
  target: ComposerTarget | null;
  any: { label: string; icon: ReactNode };
  heading: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (id: string | null) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [innerRef, width] = useContentWidth<HTMLSpanElement>();
  const label = target?.label ?? any.label;

  // Number keys pick while the menu is open.
  const onMenuKeyDown = (event: KeyboardEvent) => {
    const index = Number(event.key) - 1;
    const picked = targets[index];
    if (!(Number.isInteger(index) && picked)) {
      return;
    }
    event.preventDefault();
    onSelect(picked.id === target?.id ? null : picked.id);
    onOpenChange(false);
  };

  return (
    <motion.div
      animate={{ width }}
      className="h-8 min-w-0 shrink-0 overflow-hidden rounded-full"
      transition={{ duration: 0.25, ease: EASE_OUT }}
    >
      <span className="flex h-full w-max items-center" ref={innerRef}>
        <DropdownMenu modal={false} onOpenChange={onOpenChange} open={open}>
          <DropdownMenuTrigger asChild>
            <button
              aria-label={target ? `Goes to ${target.label}. Change` : any.label}
              className={cn(
                "group flex h-8 cursor-pointer items-center gap-1.5 rounded-full pr-2 pl-2 text-xs outline-hidden",
                "transition-[background-color,color] duration-150",
                EASE_OUT_CSS,
                "focus-visible:ring-2 focus-visible:ring-casuro-dark/15",
                "hover:bg-casuro-muted hover:text-casuro-dark data-[state=open]:bg-casuro-muted data-[state=open]:text-casuro-dark",
                target ? "font-medium text-casuro-dark" : "text-casuro-dark/70"
              )}
              type="button"
            >
              {plain ? null : (
                <span className="relative inline-grid size-4 shrink-0 place-items-center">
                  <AnimatePresence initial={false} mode="popLayout">
                    <motion.span
                      animate={{ opacity: 1, filter: "blur(0px)", rotate: 0 }}
                      className="col-start-1 row-start-1 flex items-center justify-center"
                      exit={{ opacity: 0, filter: "blur(2px)", rotate: 30 }}
                      initial={{ opacity: 0, filter: "blur(2px)", rotate: -30 }}
                      key={target?.id ?? "any"}
                      transition={{ duration: 0.18, ease: EASE_OUT }}
                    >
                      {target?.icon ?? any.icon}
                    </motion.span>
                  </AnimatePresence>
                </span>
              )}
              <span className="relative inline-grid">
                <AnimatePresence initial={false} mode="popLayout">
                  <motion.span
                    animate={{ opacity: 1, filter: "blur(0px)", y: 0 }}
                    className="col-start-1 row-start-1 max-w-[7rem] truncate whitespace-nowrap sm:max-w-[14rem]"
                    exit={{ opacity: 0, filter: "blur(2px)", y: -4 }}
                    initial={{ opacity: 0, filter: "blur(2px)", y: 4 }}
                    key={label}
                    transition={{ duration: 0.18, ease: EASE_OUT }}
                  >
                    {label}
                  </motion.span>
                </AnimatePresence>
              </span>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  "size-3 shrink-0 opacity-50 transition-transform duration-200 group-data-[state=open]:rotate-180",
                  EASE_OUT_CSS
                )}
              />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            avoidCollisions
            className="my-scroll max-h-80 w-64 origin-(--radix-dropdown-menu-content-transform-origin) rounded-xl border-casuro-dark/10 p-1 shadow-[0_8px_24px_-8px_rgb(0_0_0/0.18)]"
            collisionPadding={8}
            data-box-control
            onCloseAutoFocus={onCloseAutoFocus}
            onKeyDown={onMenuKeyDown}
            side="bottom"
            sideOffset={8}
          >
            <div className="flex items-center justify-between px-2 pt-1.5 pb-1 text-[11px] text-casuro-dark/40">
              <span>{heading}</span>
              {targets.length <= 9 && <span>Press 1–{targets.length}</span>}
            </div>
            {targets.map((item, i) => {
              const isSelected = item.id === target?.id;
              return (
                <DropdownMenuCheckboxItem
                  checked={isSelected}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 focus:bg-casuro-muted [&>span:first-child]:hidden"
                  key={item.id}
                  // Picking the one already picked clears it, like the pill's x.
                  onCheckedChange={(checked) => onSelect(checked ? item.id : null)}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center">{item.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-xs", isSelected ? "text-casuro-dark" : "text-casuro-dark/75")}>
                      {item.label}
                    </span>
                    {item.hint && <span className="block truncate text-[11px] text-casuro-dark/40">{item.hint}</span>}
                  </span>
                  {isSelected ? (
                    <Check aria-hidden="true" className="size-3.5 shrink-0 text-casuro-dark" strokeWidth={2.25} />
                  ) : (
                    i < 9 && (
                      <kbd className="w-3.5 shrink-0 text-center font-sans text-[11px] text-casuro-dark/30 tabular-nums">
                        {i + 1}
                      </kbd>
                    )
                  )}
                </DropdownMenuCheckboxItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
        <AnimatePresence initial={false} mode="popLayout">
          {target && (
            <motion.button
              animate={{ opacity: 1, filter: "blur(0px)" }}
              aria-label={`Remove ${target.label}`}
              className={cn(
                "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-casuro-dark/40 outline-hidden",
                "transition-[background-color,color] duration-150",
                EASE_OUT_CSS,
                "hover:bg-casuro-muted hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/15"
              )}
              exit={{ opacity: 0, filter: "blur(2px)", transition: { duration: 0.1 } }}
              initial={{ opacity: 0, filter: "blur(2px)" }}
              onClick={() => onSelect(null)}
              transition={{ duration: 0.18, ease: EASE_OUT }}
              type="button"
            >
              <X aria-hidden="true" className="size-3.5" />
            </motion.button>
          )}
        </AnimatePresence>
      </span>
    </motion.div>
  );
}

/** The band under the card while a request is going. */
function ActivityBand({ activity, elapsed }: { activity: string; elapsed: number }) {
  return (
    <div className="flex h-9 items-center gap-2.5 pr-3 pl-3 text-xs">
      <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-casuro-dark/50" />
      <span className="min-w-0 flex-1 truncate text-casuro-dark/55">{activity}</span>
      <span className="shrink-0 text-casuro-dark/35 tabular-nums">{seconds(elapsed)}</span>
    </div>
  );
}

type KeyFace = "send" | "newline" | "busy";

const KEY_FACES: { face: KeyFace; icon: ReactNode }[] = [
  { face: "send", icon: <ArrowUp className="size-4" strokeWidth={2.25} /> },
  { face: "busy", icon: <span className="size-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" /> },
  { face: "newline", icon: <CornerDownLeft className="size-3.5" strokeWidth={2.25} /> },
];

/**
 * Send: one small round key. It shows a new line's arrow while Shift is
 * held, turns while a request the box waits on is going, and goes down when
 * Enter is pressed on the keyboard, so the two keys feel like one.
 */
function SendKey({
  face,
  enabled,
  pressed,
  onClick,
}: {
  face: KeyFace;
  enabled: boolean;
  pressed: boolean;
  onClick: () => void;
}) {
  const lit = enabled || face === "busy";
  return (
    <button
      aria-keyshortcuts="Enter"
      aria-label={face === "busy" ? "Sending" : "Send message"}
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-full outline-hidden [@media(pointer:coarse)]:size-9",
        "focus-visible:ring-2 focus-visible:ring-casuro-dark/30",
        "transition-[background-color,color] duration-150",
        EASE_OUT_CSS,
        lit ? "bg-casuro-dark text-casuro-dark-foreground" : "bg-casuro-muted text-casuro-dark/35",
        enabled && "cursor-pointer hover:bg-casuro-dark/85",
        enabled && pressed && "bg-casuro-dark/75 hover:bg-casuro-dark/75"
      )}
      disabled={!enabled}
      onClick={onClick}
      onMouseDown={(e) => e.preventDefault()}
      title="Send (Enter)"
      type="button"
    >
      {KEY_FACES.map(({ face: f, icon }) => (
        <span
          aria-hidden="true"
          className={cn(
            "col-start-1 row-start-1 flex transition-[opacity,filter] duration-150",
            EASE_OUT_CSS,
            f === face ? "opacity-100" : "opacity-0 blur-[2px]"
          )}
          key={f}
        >
          {icon}
        </span>
      ))}
    </button>
  );
}

const ghostIcon = cn(
  "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-casuro-dark/55 outline-hidden",
  "hover:bg-casuro-muted hover:text-casuro-dark",
  "transition-[background-color,color] duration-150",
  EASE_OUT_CSS,
  "focus-visible:ring-2 focus-visible:ring-casuro-dark/20 disabled:cursor-default disabled:opacity-50"
);

export default function AIComposer({
  placeholder = "Ask anything",
  label = "Message",
  onSubmit,
  mentions: triggers = [],
  targets = [],
  anyTarget = { label: "Anyone", icon: null },
  targetsLabel = "Send to",
  iconsInMenuOnly,
  onTargetChange,
  accept,
  modelSelector,
  beforeSend,
  header,
  headerKey = "header",
  activity,
  tall = false,
  disabled = false,
  onFill,
  id,
  className,
}: AIComposerProps) {
  const [value, setValue] = useState("");
  const [caret, setCaret] = useState<number | null>(null);
  const [menuIndex, setMenuIndex] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [keyDown, setKeyDown] = useState(false);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Where to put the caret after the next render, once React has written
  // the new value into the textarea.
  const pendingCaretRef = useRef<number | null>(null);
  // The last message sent, for ↑ in an empty box.
  const lastSentRef = useRef("");
  const menuId = useId();
  const textareaId = useId();

  const found = findMentions(value, triggers);
  const mentioned = uniqueMentions(found);
  const target = targets.find((t) => t.id === targetId) ?? null;

  // The trigger typed just before the caret, if any, and what it offers.
  const at = caret === null ? null : Math.min(caret, value.length);
  const typingTrigger =
    at === null ? null : (triggers.find((t) => typingToken(value, at, t.char)) ?? null);
  const typing = typingTrigger && at !== null ? typingToken(value, at, typingTrigger.char) : null;
  const options =
    typing && typingTrigger
      ? typingTrigger.tokens.filter((t) => offers(t, typing.query)).slice(0, MENU_LIMIT)
      : [];
  const menuOpen = typing !== null && options.length > 0 && dismissedAt !== typing.start;
  const activeIndex = Math.min(menuIndex, Math.max(0, options.length - 1));

  const waits = activity !== undefined;
  const canSend = (value.trim().length > 0 || files.length > 0) && !busy && !disabled;

  useLayoutEffect(() => {
    const next = pendingCaretRef.current;
    const el = textareaRef.current;
    if (next === null || !el) {
      return;
    }
    pendingCaretRef.current = null;
    el.setSelectionRange(next, next);
    setCaret(next);
    // Runs once the edit that asked for it is written.
  }, [value]);

  // The clock ticks only while a request is going, from zero each time.
  useEffect(() => {
    if (!busy) {
      return;
    }
    const start = performance.now();
    const timer = setInterval(() => setElapsed(performance.now() - start), 100);
    return () => clearInterval(timer);
  }, [busy]);

  const edit = (next: string, nextCaret: number) => {
    setValue(next);
    setMenuIndex(0);
    setDismissedAt(null);
    pendingCaretRef.current = nextCaret;
  };

  useEffect(
    () =>
      onFill?.((words) => {
        setValue((was) => (was.trim() ? `${was.trimEnd()}\n${words}` : words));
        // After the dialog the words came from has given the focus back.
        setTimeout(() => {
          const el = textareaRef.current;
          el?.focus();
          el?.setSelectionRange(el.value.length, el.value.length);
        }, 60);
      }),
    [onFill],
  );

  const addFiles = (list: FileList | File[]) => {
    if (!accept) {
      return;
    }
    const taken = Array.from(list).filter((file) => matchesAccept(file, accept));
    if (taken.length === 0) {
      return;
    }
    // The same file twice would share a chip.
    setFiles((current) => [...current, ...taken.filter((file) => !current.some((f) => fileKey(f) === fileKey(file)))]);
  };

  const pick = (token: ComposerToken) => {
    if (!(typing && typingTrigger) || at === null) {
      return;
    }
    const after = value.slice(at);
    const spaced = after.startsWith(" ");
    const insert = `${typingTrigger.char}${token.text}${spaced ? "" : " "}`;
    edit(value.slice(0, typing.start) + insert + after, typing.start + insert.length + (spaced ? 1 : 0));
    textareaRef.current?.focus();
  };

  /** Takes every mention of one thing out of the message. */
  const removeMention = (mention: Mention) => {
    let next = value;
    let first = value.length;
    for (const m of [...found].reverse()) {
      if (m.char !== mention.char || m.token.id !== mention.token.id) {
        continue;
      }
      const end = next[m.end] === " " ? m.end + 1 : m.end;
      next = next.slice(0, m.start) + next.slice(end);
      first = m.start;
    }
    edit(next, Math.min(first, next.length));
    textareaRef.current?.focus();
  };

  /** The @ key: starts a mention where the caret is. */
  const insertTrigger = (char: string) => {
    const el = textareaRef.current;
    const where = el && document.activeElement === el ? el.selectionStart : value.length;
    const before = value.slice(0, where);
    const insert = before === "" || ENDS_IN_SPACE.test(before) ? char : ` ${char}`;
    el?.focus();
    edit(before + insert + value.slice(where), where + insert.length);
  };

  const choose = (next: string | null) => {
    setTargetId(next);
    onTargetChange?.(next);
  };

  const submit = async () => {
    if (!canSend) {
      return;
    }
    const message: ComposerMessage = { text: value, files, target };
    lastSentRef.current = value;
    if (waits) {
      setElapsed(0);
      setBusy(true);
      try {
        await onSubmit(message);
        setValue("");
        setFiles([]);
      } catch {
        // What was typed stays in the box; whoever runs the request says
        // why it failed.
      } finally {
        setBusy(false);
      }
      return;
    }
    setValue("");
    setFiles([]);
    setCaret(0);
    let sent: unknown;
    try {
      sent = await onSubmit(message);
    } catch {
      sent = false;
    }
    // A message that did not go is handed back to edit, unless the box has
    // been written in since.
    if (sent === false) {
      setValue((now) => now || message.text);
      setFiles((now) => (now.length > 0 ? now : message.files));
    }
  };

  /** Enter sends, and the key on screen goes down with it. */
  const pressEnter = () => {
    if (!canSend) {
      return;
    }
    setKeyDown(true);
    setTimeout(() => setKeyDown(false), KEY_PRESS_MS);
    void submit();
  };

  /** Arrows, Enter, Tab and Esc while the mention menu is open. */
  const handleMenuKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setMenuIndex((activeIndex + step + options.length) % options.length);
      return true;
    }
    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      // Tab picks rather than moves focus on.
      e.preventDefault();
      pick(options[activeIndex]);
      return true;
    }
    if (e.key === "Escape" && typing) {
      e.preventDefault();
      setDismissedAt(typing.start);
      return true;
    }
    return false;
  };

  /** Backspace and Delete take a whole mention, never half of it. */
  const handleMentionDelete = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) {
      return false;
    }
    const where = el.selectionStart;
    const hit = found.find((m) =>
      e.key === "Backspace" ? where > m.start && where <= m.end : where >= m.start && where < m.end
    );
    if (!hit) {
      return false;
    }
    e.preventDefault();
    edit(value.slice(0, hit.start) + value.slice(hit.end), hit.start);
    return true;
  };

  const handleEmptyKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // ↑ brings back the last message, as in a terminal.
    if (e.key === "ArrowUp" && lastSentRef.current && files.length === 0) {
      e.preventDefault();
      edit(lastSentRef.current, lastSentRef.current.length);
      return true;
    }
    // "/" opens the picker, keyboard first.
    if (e.key === "/" && targets.length > 0) {
      e.preventDefault();
      setPickerOpen(true);
      return true;
    }
    // Backspace takes the pick off, as in a tag field.
    if (e.key === "Backspace" && targetId) {
      e.preventDefault();
      choose(null);
      return true;
    }
    return false;
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    setShiftHeld(e.shiftKey);
    // Enter during IME composition confirms the candidate; it must not send.
    if (e.nativeEvent.isComposing) {
      return;
    }
    if (menuOpen && handleMenuKey(e)) {
      return;
    }
    if ((e.key === "Backspace" || e.key === "Delete") && handleMentionDelete(e)) {
      return;
    }
    if (value === "" && handleEmptyKey(e)) {
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      pressEnter();
    }
  };

  // Mouse convenience: a click on the box around the field focuses it.
  // Clicks on the controls, and in their panels, keep their own behaviour.
  const handleFrameClick = (clicked: EventTarget) => {
    if (clicked instanceof Element && clicked.closest("button, input, label, [role=menu], [data-box-control]")) {
      return;
    }
    textareaRef.current?.focus();
  };

  let keyFace: KeyFace = "send";
  if (busy) {
    keyFace = "busy";
  } else if (shiftHeld) {
    keyFace = "newline";
  }

  const at_ = triggers.find((t) => t.char === "@");
  const chips = mentioned.length + files.length > 0;
  const tint = target?.color;
  const field = cn(
    "col-start-1 row-start-1 whitespace-pre-wrap break-words px-4 pt-3.5 pb-1",
    tall ? "min-h-[92px]" : "min-h-[56px]"
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className={cn("w-full", className)}>
        {/* The click is a pointer-only shortcut; the textarea and the
            controls inside are keyboard reachable. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: drop target and click-to-focus; keyboard users have the attach key and the field */}
        <div
          className={cn(
            "relative w-full cursor-text rounded-[22px] p-1 text-left transition-colors duration-200",
            // The picked one's colour washes the frame; nobody picked, it is plain.
            tint ? "bg-[color-mix(in_oklab,var(--tool)_9%,var(--color-casuro-muted))]" : "bg-casuro-muted"
          )}
          id={id}
          onClick={(e) => handleFrameClick(e.target)}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsDragging(false);
            }
          }}
          onDragOver={(e) => {
            if (accept && hasFiles(e)) {
              e.preventDefault();
              setIsDragging(true);
            }
          }}
          onDrop={(e) => {
            if (!(accept && hasFiles(e))) {
              return;
            }
            e.preventDefault();
            setIsDragging(false);
            addFiles(e.dataTransfer.files);
          }}
          style={tint ? ({ "--tool": tint } as CSSProperties) : undefined}
        >
          {/* The line on top: the caller's own while it has one, otherwise
              who the ask goes to. One fades out as the other fades in. */}
          <AnimatePresence initial={false} mode="wait">
            {header ? (
              <motion.div
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                initial={{ opacity: 0, y: 3 }}
                key={headerKey}
                transition={{ duration: 0.18, ease: EASE_OUT }}
              >
                {header}
              </motion.div>
            ) : (
              targets.length > 0 && (
                <motion.div
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  initial={{ opacity: 0, y: 3 }}
                  key="target"
                  transition={{ duration: 0.18, ease: EASE_OUT }}
                >
                  <TargetBand
                    any={anyTarget}
                    onOpen={() => setPickerOpen(true)}
                    plain={iconsInMenuOnly}
                    target={target}
                  />
                </motion.div>
              )
            )}
          </AnimatePresence>

          {/* The context bar: what the message brings, mentions then files. */}
          <AnimatePresence initial={false}>
            {chips && (
              <motion.div
                animate={{ height: "auto", opacity: 1 }}
                className="overflow-hidden"
                exit={{ height: 0, opacity: 0 }}
                initial={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: EASE_OUT }}
              >
                <ul
                  aria-label="Context"
                  className="flex h-10 items-center gap-1 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  <AnimatePresence initial={false} mode="popLayout">
                    {mentioned.map((mention) => (
                      <ContextChip
                        face={mention.token.face}
                        key={`${mention.char}${mention.token.id}`}
                        label={mention.token.text}
                        onRemove={() => removeMention(mention)}
                      />
                    ))}
                    {files.map((file) => (
                      <ContextChip
                        face={<FileFace file={file} />}
                        key={fileKey(file)}
                        label={file.name}
                        onRemove={() => {
                          setFiles((current) => current.filter((f) => f !== file));
                          textareaRef.current?.focus();
                        }}
                      />
                    ))}
                  </AnimatePresence>
                </ul>
              </motion.div>
            )}
          </AnimatePresence>

          <div
            className={cn(
              "relative rounded-[18px] bg-background ring-1 transition-shadow duration-150",
              tint
                ? "ring-(--tool)/25 has-[textarea:focus-visible]:ring-(--tool)/60"
                : "ring-casuro-dark/8 has-[textarea:focus-visible]:ring-casuro-dark/20",
              isDragging && "ring-casuro-dark/40"
            )}
          >
            <AnimatePresence>
              {menuOpen && typingTrigger && (
                <MentionMenu
                  activeIndex={activeIndex}
                  id={menuId}
                  label={typingTrigger.label}
                  onHover={setMenuIndex}
                  onPick={pick}
                  options={options}
                />
              )}
            </AnimatePresence>

            <label className="sr-only" htmlFor={textareaId}>
              {label}
            </label>
            {/* The backdrop and the textarea share one grid cell. The
                backdrop sets the height, so the box grows with the text. */}
            <div className="my-scroll max-h-60">
              <div className="grid text-[15px] leading-relaxed [@media(pointer:coarse)]:text-base">
                <div aria-hidden="true" className={cn(field, "pointer-events-none text-casuro-dark")}>
                  <MessageBackdrop mentions={found} value={value} />
                </div>
                <textarea
                  aria-activedescendant={menuOpen ? `${menuId}-${activeIndex}` : undefined}
                  aria-autocomplete={triggers.length > 0 ? "list" : undefined}
                  aria-controls={menuOpen ? menuId : undefined}
                  className={cn(
                    field,
                    "resize-none overflow-hidden bg-transparent text-transparent caret-casuro-dark outline-none selection:bg-casuro-dark/15 placeholder:text-casuro-dark/35 disabled:cursor-default"
                  )}
                  disabled={disabled || busy}
                  id={textareaId}
                  onBlur={() => {
                    setShiftHeld(false);
                    setCaret(null);
                  }}
                  onChange={(e) => {
                    setValue(e.target.value);
                    setCaret(e.target.selectionStart);
                    setMenuIndex(0);
                    setDismissedAt(null);
                  }}
                  onKeyDown={handleKeyDown}
                  onKeyUp={(e) => setShiftHeld(e.shiftKey)}
                  onPaste={(e) => {
                    if (accept && e.clipboardData.files.length > 0) {
                      e.preventDefault();
                      addFiles(e.clipboardData.files);
                    }
                  }}
                  onSelect={(e) => {
                    const el = e.currentTarget;
                    setCaret(el.selectionStart === el.selectionEnd ? el.selectionStart : null);
                  }}
                  placeholder={target?.placeholder ?? placeholder}
                  ref={textareaRef}
                  rows={1}
                  style={tint ? { caretColor: tint } : undefined}
                  value={value}
                />
              </div>
            </div>

            <div className="flex items-center gap-0.5 px-2 pt-1 pb-2">
              {accept && (
                <>
                  <button
                    aria-label="Attach files"
                    className={ghostIcon}
                    disabled={disabled || busy}
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach files, or drop or paste them"
                    type="button"
                  >
                    <Plus aria-hidden="true" className="size-4" />
                  </button>
                  <input
                    accept={accept}
                    className="hidden"
                    multiple
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        addFiles(e.target.files);
                      }
                      // Cleared so picking the same file again still fires.
                      e.target.value = "";
                    }}
                    ref={fileInputRef}
                    tabIndex={-1}
                    type="file"
                  />
                </>
              )}
              {at_ && (
                <button
                  aria-label={at_.label}
                  className={ghostIcon}
                  disabled={disabled || busy}
                  onClick={() => insertTrigger("@")}
                  onMouseDown={(e) => e.preventDefault()}
                  title={`${at_.label} (@)`}
                  type="button"
                >
                  <AtSign aria-hidden="true" className="size-4" />
                </button>
              )}
              {targets.length > 0 && (
                <TargetPill
                  any={anyTarget}
                  heading={targetsLabel}
                  onCloseAutoFocus={(event) => {
                    // Focus goes back to the field, not the pill, so typing carries on.
                    event.preventDefault();
                    textareaRef.current?.focus();
                  }}
                  onOpenChange={setPickerOpen}
                  onSelect={(next) => {
                    choose(next);
                    textareaRef.current?.focus();
                  }}
                  open={pickerOpen}
                  plain={iconsInMenuOnly}
                  target={target}
                  targets={targets}
                />
              )}
              {/* A click on the selector, or in its panels, is the selector's. */}
              {modelSelector && (
                <div className="contents" data-box-control>
                  {modelSelector}
                </div>
              )}
              <div className="min-w-0 flex-1" />
              {beforeSend && (
                <div className="contents" data-box-control>
                  {beforeSend}
                </div>
              )}
              <SendKey enabled={canSend} face={keyFace} onClick={() => void submit()} pressed={keyDown} />
            </div>

            {/* Shown while files are dragged over the box. */}
            <div
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-0 flex items-center justify-center rounded-[18px] border border-casuro-dark/30 border-dashed bg-background/85 text-casuro-dark/70 text-xs transition-opacity duration-150",
                isDragging ? "opacity-100" : "opacity-0"
              )}
            >
              Drop files to attach
            </div>
          </div>

          <AnimatePresence initial={false}>
            {busy && activity && (
              <motion.div
                animate={{ height: "auto", opacity: 1 }}
                className="overflow-hidden"
                exit={{ height: 0, opacity: 0 }}
                initial={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: EASE_OUT }}
              >
                <ActivityBand activity={activity} elapsed={elapsed} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <output aria-live="polite" className="sr-only">
          {busy && activity}
        </output>
      </div>
    </MotionConfig>
  );
}

/**
 * The line on top of a chat's box at rest: a model's mark, what it is
 * about, and a key onto it (e.g. Casuro Auto and "Use it"), which reads
 * "In use" once it is the one picked.
 */
export function ComposerNote({
  icon,
  text,
  action,
  inUse,
  onAction,
}: {
  icon?: ReactNode;
  text: string;
  action: string;
  inUse: boolean;
  onAction: () => void;
}) {
  return (
    <div className="flex h-9 items-center gap-2 pr-1.5 pl-3 text-xs">
      {icon && (
        <span className="flex size-3.5 shrink-0 items-center justify-center text-casuro-dark [&_svg]:size-3.5">
          {icon}
        </span>
      )}
      <p className="min-w-0 flex-1 truncate text-casuro-dark/60">{text}</p>
      <button
        className={cn(
          "flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 font-medium outline-hidden",
          "transition-[background-color,color] duration-150",
          EASE_OUT_CSS,
          "focus-visible:ring-2 focus-visible:ring-casuro-dark/20",
          inUse ? "cursor-default text-casuro-dark/40" : "text-casuro-dark hover:bg-casuro-dark/5"
        )}
        disabled={inUse}
        onClick={onAction}
        type="button"
      >
        {inUse ? (
          <>
            <Check aria-hidden="true" className="size-3" />
            In use
          </>
        ) : (
          action
        )}
      </button>
    </div>
  );
}
