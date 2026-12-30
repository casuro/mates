"use client";

import { useMemo, useState } from "react";
import { CaretDown, Check } from "@phosphor-icons/react/ssr";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { filterModels } from "@/components/kokonutui/ai-model-selector";
import { cn } from "@/lib/utils";
import { ProviderLogo, opticalSize, providerName } from "@/components/ai/provider-logo";

// The model picker shared by the task dialogs.

type CatalogModel = {
  id: string;
  label: string;
  provider: string;
  costPer1MInput: number;
  costPer1MOutput: number;
  older?: true;
};

// A row out of view is not laid out or painted: there may be hundreds.
const ROW = "h-9 cursor-pointer gap-2.5 rounded-lg px-2 text-[13px] [contain-intrinsic-size:auto_2.25rem] [content-visibility:auto]";

/**
 * The trigger shows whichever model actually runs, muted when it is inherited
 * rather than chosen here. That carries the state on its own, so the rows need
 * no badges or explanatory copy.
 */
export function ModelSelect({
  value,
  effectiveLabel,
  options,
  inheritLabel,
  onChange,
  disabled,
  bare = false,
}: {
  value: string | null;
  effectiveLabel: string;
  options: CatalogModel[];
  inheritLabel: string;
  onChange: (model: string | null) => void;
  disabled?: boolean;
  /** No border or field chrome: for rows that should read as a list. */
  bare?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = options.find((m) => m.id === value);
  // The mark of whatever is actually running: the chosen model, or the
  // one being inherited, which the caller names in effectiveLabel.
  const provider =
    selected?.provider ?? options.find((m) => m.label === effectiveLabel)?.provider ?? null;
  const shown = useMemo(
    () => filterModels(options.map((m) => ({ ...m, name: m.label, maker: providerName(m.provider) })), query, value ?? undefined),
    [options, query, value],
  );

  const pick = (model: string | null) => {
    setOpen(false);
    if (model !== value) onChange(model);
  };

  return (
    // Modal: it opens in a dialog, which would keep the wheel from its list.
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        className={cn(
          "flex h-9 w-[190px] min-w-0 items-center justify-between gap-2 rounded-md border border-input px-3 text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
          !value && "text-muted-foreground",
          bare &&
            "h-8 w-auto max-w-[200px] gap-1.5 border-0 px-2 text-[13px] hover:bg-casuro-dark/[0.06] data-[state=open]:bg-casuro-dark/[0.06]",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          {provider && <ProviderLogo provider={provider} size={opticalSize(provider, 15)} />}
          <span className="min-w-0 truncate">{selected?.label ?? effectiveLabel}</span>
        </span>
        <CaretDown className="size-3.5 shrink-0 opacity-50" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[280px] rounded-xl p-0">
        <Command shouldFilter={false} className="rounded-xl">
          <CommandInput value={query} onValueChange={setQuery} placeholder="Search models" className="text-[13px]" />
          <CommandList className="max-h-[280px]">
            <CommandEmpty className="py-4 text-center text-[13px] text-muted-foreground">No models found</CommandEmpty>
            <CommandGroup>
              {!query && (
                <CommandItem value="inherit" onSelect={() => pick(null)} className={cn(ROW, "text-muted-foreground")}>
                  <span className="min-w-0 flex-1 truncate">{inheritLabel}</span>
                  {value === null && <Check className="size-3.5" />}
                </CommandItem>
              )}
              {shown.map((m) => (
                <CommandItem key={m.id} value={m.id} onSelect={() => pick(m.id)} className={ROW}>
                  {/* Mark, name, price: everything needed to choose, on one
                      line, so the list is scanned rather than read. */}
                  <ProviderLogo provider={m.provider} size={opticalSize(m.provider, 16)} />
                  <span className="min-w-0 flex-1 truncate">{m.label}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                    ${m.costPer1MInput}
                    <span className="mx-0.5 text-casuro-dark/25">·</span>
                    ${m.costPer1MOutput}
                  </span>
                  {m.id === value && <Check className="size-3.5" />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
