"use client";

/**
 * @author: @kokonutui
 * @description: AI Input Selector (its model menu and effort menu)
 * @version: 2.0.0
 * @date: 2026-10-15
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 *
 * Taken from Kokonut UI's `ai-prompt` registry item (AI Input Selector
 * 2.0.0): its `ModelMenu` and `EffortMenu`, the model and how hard it
 * thinks as two independent controls, each with its own trigger and panel.
 *
 * Changed for Casuro: the two menus stand on their own, for any composer's
 * bar; they are Radix popovers (Base UI is not in this app) that open
 * downward when there is room below and flip up when there is not; the
 * model panel is compact, has a search field that filters on the name and
 * the maker as you type, and shows at most five rows, the rest by
 * scrolling; a model may bring its maker's mark and may have no levels
 * (Casuro Auto picks its own, so the effort control hides); the effort is
 * called the thinking level; there are no description lines; there is no
 * demo data, and it wears the brand tokens.
 */

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { cn } from "@/lib/utils";

export interface EffortLevel {
  id: string;
  label: string;
}

export interface ModelOption {
  id: string;
  name: string;
  /** Who makes it, e.g. "Anthropic": the search matches it too. */
  maker?: string;
  /** Drawn before the name; a maker's mark. */
  icon?: ReactNode;
  /** Thinking levels the model supports, lowest first; none hides the control. */
  efforts: EffortLevel[];
  /** Effort to land on when the model is picked fresh. */
  defaultEffort?: string;
  /** Not one of its maker's current models: listed once it is searched for, or chosen. */
  older?: boolean;
}

export interface ModelSelection {
  model: string;
  effort: string;
}

interface AIModelSelectorProps {
  models: ModelOption[];
  /** Controlled selection. Pair with `onChange`. */
  value?: ModelSelection;
  defaultValue?: ModelSelection;
  onChange?: (value: ModelSelection) => void;
  className?: string;
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
/** Rows the model list shows before it scrolls. */
const VISIBLE_ROWS = 5;
const NOT_ALPHANUMERIC = /[^a-z0-9]/g;

const effortIndex = (model: ModelOption, effort: string) =>
  Math.max(
    0,
    model.efforts.findIndex((level) => level.id === effort)
  );

/**
 * The effort to keep when switching models: the same level if the new model
 * has it, otherwise the one at the same relative height on its scale.
 */
function carryEffort(from: ModelOption, to: ModelOption, effort: string) {
  // A model with no levels keeps the level it was handed, for the next
  // model that has them.
  if (
    to.efforts.length === 0 ||
    to.efforts.some((level) => level.id === effort)
  ) {
    return effort;
  }
  const share =
    from.efforts.length > 1
      ? effortIndex(from, effort) / (from.efforts.length - 1)
      : 0;
  const index = Math.round(share * (to.efforts.length - 1));
  return to.efforts[index]?.id ?? to.defaultEffort ?? to.efforts[0].id;
}

/** Lower case, letters and digits only: "x-AI" and "xai" are the same maker. */
const fold = (text: string) => text.toLowerCase().replace(NOT_ALPHANUMERIC, "");

/**
 * The models whose name or maker holds what was typed, in their order. With
 * nothing typed, all but the older ones, and the one that is `chosen`.
 */
export function filterModels<T extends Pick<ModelOption, "id" | "name" | "maker" | "older">>(models: T[], query: string, chosen?: string) {
  const wanted = fold(query);
  if (!wanted) {
    return models.filter((model) => !model.older || model.id === chosen);
  }
  return models.filter(
    (model) =>
      fold(model.name).includes(wanted) ||
      (model.maker !== undefined && fold(model.maker).includes(wanted))
  );
}

/** Rising bars, filled up to the current effort, like a signal meter. */
function EffortBars({ count, level }: { count: number; level: number }) {
  return (
    <span aria-hidden="true" className="flex h-3 items-end gap-[2px]">
      {Array.from({ length: count }, (_, i) => (
        <span
          className={cn(
            "w-[3px] rounded-[1px] transition-colors duration-200",
            i <= level ? "bg-casuro-dark" : "bg-casuro-dark/20"
          )}
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed bars, never reordered
          key={i}
          style={{
            height: `${((i + 1) / count) * 100}%`,
            // Bars fill bottom up and empty top down.
            transitionDelay: `${(i <= level ? i : count - 1 - i) * 30}ms`,
          }}
        />
      ))}
    </span>
  );
}

const ghostButton = cn(
  "group flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-casuro-dark/70 text-xs outline-hidden",
  "hover:bg-casuro-muted hover:text-casuro-dark data-[state=open]:bg-casuro-muted data-[state=open]:text-casuro-dark",
  "transition-[background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
  "focus-visible:ring-2 focus-visible:ring-casuro-dark/30"
);

// One hairline and a soft shadow, as the composer's other menus; it grows
// out of its trigger, from whichever side it opened on.
const panel = cn(
  "z-50 rounded-xl border border-casuro-dark/10 bg-background text-casuro-dark shadow-[0_8px_24px_-8px_rgb(0_0_0/0.18)] outline-hidden",
  "data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-reduce:animate-none"
);

// Below the trigger when there is room, above it when there is not: a
// chat's prompt sits at its foot.
const placement = {
  side: "bottom",
  align: "start",
  sideOffset: 6,
  collisionPadding: 8,
  avoidCollisions: true,
} as const;

function ModelMenu({
  models,
  selected,
  onSelect,
}: {
  models: ModelOption[];
  selected: ModelOption;
  onSelect: (model: ModelOption) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const optionId = (index: number) => `${listId}-${index}`;
  const shown = useMemo(() => filterModels(models, query, selected.id), [models, query, selected.id]);
  const activeIndex = Math.min(active, shown.length - 1);

  // The row under the keyboard stays in view as it moves.
  useEffect(() => {
    if (!open || activeIndex < 0) {
      return;
    }
    document
      .getElementById(`${listId}-${activeIndex}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, listId]);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    setQuery("");
    // Opens on the current model, so Enter alone keeps it.
    setActive(Math.max(0, filterModels(models, "", selected.id).findIndex((m) => m.id === selected.id)));
  };

  const pick = (model: ModelOption) => {
    onSelect(model);
    setOpen(false);
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || shown.length === 0) {
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      setActive((activeIndex + step + shown.length) % shown.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(shown[activeIndex]);
    }
  };

  return (
    <Popover.Root onOpenChange={onOpenChange} open={open}>
      <Popover.Trigger
        aria-label={`Model: ${selected.name}. Change`}
        className={cn(ghostButton, "pr-2")}
      >
        {selected.icon && (
          <span className="flex shrink-0 items-center [&_svg]:size-3.5">
            {selected.icon}
          </span>
        )}
        {/* Only the name swaps; the chevron stays put. */}
        <span className="relative inline-grid min-w-0">
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              animate={{ opacity: 1, filter: "blur(0px)" }}
              className="col-start-1 row-start-1 truncate font-medium"
              exit={{ opacity: 0, filter: "blur(2px)" }}
              initial={{ opacity: 0, filter: "blur(2px)" }}
              key={selected.id}
              transition={{ duration: 0.15, ease: EASE_OUT }}
            >
              {selected.name}
            </motion.span>
          </AnimatePresence>
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-3 shrink-0 opacity-50 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-data-[state=open]:rotate-180"
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          {...placement}
          aria-label="Model"
          className={cn(panel, "w-64 origin-(--radix-popover-content-transform-origin)")}
          // A click in here belongs to the menu, not to the box around it.
          data-box-control
        >
          <div className="flex h-9 items-center gap-2 border-casuro-dark/8 border-b px-3">
            <Search aria-hidden="true" className="size-3.5 shrink-0 text-casuro-dark/40" />
            <input
              aria-activedescendant={shown.length > 0 ? optionId(activeIndex) : undefined}
              aria-autocomplete="list"
              aria-controls={listId}
              aria-expanded="true"
              aria-label="Search models"
              className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-casuro-dark outline-hidden placeholder:text-casuro-dark/40 [@media(pointer:coarse)]:text-base"
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onSearchKey}
              placeholder="Search models"
              role="combobox"
              spellCheck={false}
              value={query}
            />
          </div>
          {shown.length === 0 ? (
            <p className="px-3 py-2.5 text-casuro-dark/45 text-xs">No models found</p>
          ) : (
            <div
              aria-label="Models"
              // The app's quiet scrollbar (globals.css .my-scroll): no track, a
              // thin thumb only while the pointer is on the list.
              className="my-scroll overscroll-contain p-1"
              id={listId}
              // In a dialog, which otherwise keeps the wheel to itself.
              onTouchMove={(event) => event.stopPropagation()}
              onWheel={(event) => event.stopPropagation()}
              role="listbox"
              // Five rows of 2rem and the list's own padding.
              style={{ maxHeight: `calc(${VISIBLE_ROWS * 2}rem + 0.5rem)` }}
            >
              {shown.map((model, index) => {
                const current = model.id === selected.id;
                return (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: options are driven from the search field with the arrow keys
                  <div
                    aria-selected={current}
                    className={cn(
                      // Hundreds may match: a row out of view is not laid out or painted.
                      "flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2 text-[13px] [contain-intrinsic-size:auto_2rem] [content-visibility:auto]",
                      index === activeIndex && "bg-casuro-muted"
                    )}
                    id={optionId(index)}
                    key={model.id}
                    onClick={() => pick(model)}
                    onPointerMove={() => setActive(index)}
                    role="option"
                    tabIndex={-1}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5">
                      {model.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{model.name}</span>
                    <Check
                      aria-hidden="true"
                      className={cn("size-3.5 shrink-0", !current && "invisible")}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * How hard the model thinks. A separate control from the model, so it can
 * be turned up for one hard question without opening the model list.
 */
function EffortMenu({
  efforts,
  value,
  onChange,
}: {
  efforts: EffortLevel[];
  value: number;
  onChange: (index: number) => void;
}) {
  const current = efforts[value];
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={`Thinking level: ${current.label}. Change`}
        className={cn(ghostButton, "shrink-0")}
      >
        <EffortBars count={efforts.length} level={value} />
        <span className="tabular-nums">{current.label}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          {...placement}
          className={cn(panel, "w-44 origin-(--radix-dropdown-menu-content-transform-origin) p-1")}
          data-box-control
        >
          <DropdownMenu.Label className="px-2 pt-1.5 pb-1 text-[11px] text-casuro-dark/45">
            Thinking level
          </DropdownMenu.Label>
          {/* Highest first, so the list reads like the bars: up is more. */}
          <DropdownMenu.RadioGroup
            onValueChange={(id) => {
              const index = efforts.findIndex((level) => level.id === id);
              if (index >= 0) {
                onChange(index);
              }
            }}
            value={current.id}
          >
            {[...efforts].reverse().map((level) => {
              const index = efforts.indexOf(level);
              return (
                <DropdownMenu.RadioItem
                  className="flex h-8 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2 text-[13px] outline-hidden data-[highlighted]:bg-casuro-muted"
                  key={level.id}
                  value={level.id}
                >
                  <EffortBars count={efforts.length} level={index} />
                  <span className="min-w-0 flex-1 truncate">{level.label}</span>
                  <Check
                    aria-hidden="true"
                    className={cn("size-3.5 shrink-0", index !== value && "invisible")}
                  />
                </DropdownMenu.RadioItem>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export default function AIModelSelector({
  models,
  value: valueProp,
  defaultValue,
  onChange,
  className,
}: AIModelSelectorProps) {
  const first = models[0];
  const [inner, setInner] = useState<ModelSelection>(
    defaultValue ?? {
      model: first.id,
      effort: first.defaultEffort ?? first.efforts[0]?.id ?? "",
    }
  );
  const value = valueProp ?? inner;
  const model = models.find((item) => item.id === value.model) ?? first;
  const level = effortIndex(model, value.effort);

  const commit = (next: ModelSelection) => {
    if (valueProp === undefined) {
      setInner(next);
    }
    onChange?.(next);
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className={cn("flex min-w-0 items-center gap-0.5", className)}>
        <ModelMenu
          models={models}
          onSelect={(next) =>
            commit({ model: next.id, effort: carryEffort(model, next, value.effort) })
          }
          selected={model}
        />
        {model.efforts.length > 0 && (
          <EffortMenu
            efforts={model.efforts}
            onChange={(index) => commit({ model: model.id, effort: model.efforts[index].id })}
            value={level}
          />
        )}
      </div>
    </MotionConfig>
  );
}
