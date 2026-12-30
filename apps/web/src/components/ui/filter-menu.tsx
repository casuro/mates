"use client";

import { CaretDown } from "@phosphor-icons/react/ssr";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

// A table column's header as a filter: the label, a count when some
// options are picked, and a menu of checkboxes. The same in every admin
// table so a reader learns it once.
export function FilterMenu({
  label,
  options,
  selected,
  onToggle,
  capitalize = true,
}: {
  label: string;
  options: readonly { id: string; label: string }[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  /** Capitalize each word of an option; off for labels already written as shown ("Light score"). */
  capitalize?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium tracking-[0.1em] uppercase transition-colors",
            selected.size > 0
              ? "bg-casuro-dark text-casuro-dark-foreground"
              : "text-muted-foreground hover:bg-casuro-dark/[0.06]",
          )}
        >
          {label}
          {selected.size > 0 && <span className="tabular-nums">{selected.size}</span>}
          <CaretDown className="size-2.5" weight="bold" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[150px]">
        {options.map((o) => (
          <DropdownMenuCheckboxItem
            key={o.id}
            checked={selected.has(o.id)}
            onCheckedChange={() => onToggle(o.id)}
            onSelect={(e) => e.preventDefault()}
            className={cn("text-[13px]", capitalize && "capitalize")}
          >
            {o.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
