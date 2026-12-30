"use client";

import { useRef, useState } from "react";
import { CaretDown } from "@phosphor-icons/react/dist/ssr/CaretDown";
import { Check } from "@phosphor-icons/react/dist/ssr/Check";
import { UserCircle } from "@phosphor-icons/react/dist/ssr/UserCircle";
import { UserPlus } from "@phosphor-icons/react/dist/ssr/UserPlus";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { whoKey } from "@/lib/board-view";
import type { BoardPeople, Who } from "@/lib/project-board";
import { cn } from "@/lib/utils";
import { WhoFace } from "./who";

// Who does a card: a teammate, a mate or an
// outside agent, picked the same way.

const GROUPS = [
  { key: "users", heading: "People" },
  { key: "mates", heading: "Mates" },
  { key: "outside", heading: "Agents" },
] as const;

/** More names than this and the list gets a search field. */
const SEARCH_FROM = 8;

export function AssigneePicker({
  value,
  people,
  onChange,
  compact = false,
}: {
  value?: Who | null;
  people: BoardPeople | undefined;
  onChange: (who: Who | null) => void;
  /** The picture alone, for a card's one-line form. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const count = people ? people.users.length + people.mates.length + people.outside.length : 0;
  const chosen = value ? whoKey(value) : null;
  const label = value ? `Assigned to ${value.name}` : "Assign";
  const pick = (who: Who | null) => {
    setOpen(false);
    if ((who ? whoKey(who) : null) !== chosen) onChange(who);
  };

  return (
    // Modal, so its list scrolls inside a dialog or a sheet too.
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={compact ? label : undefined}
          className={cn(
            "flex cursor-pointer items-center text-casuro-dark outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-casuro-dark/30",
            compact
              ? "size-7 shrink-0 justify-center rounded-full hover:bg-casuro-dark/5"
              : "h-8 max-w-full min-w-0 gap-2 rounded-lg px-2 text-sm hover:bg-casuro-muted data-[state=open]:bg-casuro-muted",
          )}
        >
          {value ? (
            <WhoFace who={value} size={20} />
          ) : compact ? (
            <UserPlus aria-hidden className="size-4 text-muted-foreground" />
          ) : (
            <UserCircle aria-hidden className="size-5 shrink-0 text-muted-foreground" />
          )}
          {!compact && (
            <>
              <span className={cn("min-w-0 truncate", !value && "text-muted-foreground")}>{value?.name ?? "No one"}</span>
              <CaretDown aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={compact ? "end" : "start"}
        collisionPadding={12}
        className="w-60 overflow-hidden p-0"
        // The list itself takes the arrow keys when there is no search field.
        onOpenAutoFocus={(event) => {
          if (count >= SEARCH_FROM) return;
          event.preventDefault();
          list.current?.focus();
        }}
      >
        <Command ref={list} label="Assign to" defaultValue={chosen ?? undefined} className="outline-hidden">
          {count >= SEARCH_FROM && <CommandInput placeholder="Search" />}
          <CommandList className="max-h-[min(22rem,calc(var(--radix-popover-content-available-height)-2.5rem))]">
            {people ? <CommandEmpty>No one found</CommandEmpty> : <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>}
            {value && (
              <CommandGroup>
                <CommandItem value="none" keywords={["No one"]} onSelect={() => pick(null)} className="cursor-pointer rounded-lg">
                  <UserCircle aria-hidden className="size-5" />
                  No one
                </CommandItem>
              </CommandGroup>
            )}
            {people &&
              GROUPS.map(({ key, heading }) =>
                people[key].length === 0 ? null : (
                  <CommandGroup key={key} heading={heading}>
                    {people[key].map((who) => (
                      <CommandItem
                        key={who.id}
                        value={whoKey(who)}
                        keywords={[who.name]}
                        onSelect={() => pick(who)}
                        className="cursor-pointer rounded-lg"
                      >
                        {/* One slot for every kind of face, so the names line up. */}
                        <span className="flex w-5 shrink-0 justify-center">
                          <WhoFace who={who} size={20} />
                        </span>
                        <span className="min-w-0 flex-1 truncate">{who.name}</span>
                        {whoKey(who) === chosen && <Check aria-label="Chosen" className="size-3.5" />}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ),
              )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
