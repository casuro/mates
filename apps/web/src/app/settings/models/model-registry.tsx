"use client";

import { SettingsSearch } from "@/components/settings/kit";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import {
  File,
  Image as ImageIcon,
  Lightbulb,
  Lightning,
  Rows,
  SquaresFour,
  TextT,
  Waveform,
} from "@phosphor-icons/react/ssr";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { FilterMenu } from "@/components/ui/filter-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { ModelCard } from "./model-card";
import { ProviderLogo, opticalSize, providerName } from "@/components/ai/provider-logo";
import { modelPrice, shortModelName } from "@/lib/mate-chat/model-facts";
import { ModelDetails } from "./model-details";
import type { Doc } from "../../../../convex/_generated/dataModel";
import { startsOn } from "../../../../convex/lib/ai/dynamicModels";
import { cn } from "@/lib/utils";
import { SLAB } from "@/components/brand/corners";

type Sort = "intelligence" | "price" | "name";

/** Rows shown before asking, and each time the reader asks again. */
const PAGE = 10;

const MODALITY_OPTIONS = ["text", "image", "file", "audio"] as const;
const STATE_OPTIONS = [
  { id: "enabled", label: "Enabled" },
  { id: "in-use", label: "In use" },
] as const;
const TIER_OPTIONS = ["frontier", "standard", "economy"] as const;

function ctx(tokens: number | undefined): string {
  if (!tokens) return "—";
  return tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 ? 1 : 0)}M` : `${Math.round(tokens / 1000)}K`;
}

/** Twenty characters, so the column keeps one width whatever it holds. */
function clipName(name: string): string {
  const short = shortModelName(name);
  return short.length > 20 ? `${short.slice(0, 19).trimEnd()}…` : short;
}

function steps(value: number | undefined, thresholds: number[]): number {
  if (value === undefined) return 0;
  return thresholds.filter((t) => value >= t).length;
}

// The registry: every model we can call, as cards. Synced nightly from
// OpenRouter (convex/ai/models.ts), so what is on screen is what the
// provider will actually charge and accept today.

/** The modality glyphs, in one order, unsupported ones struck through. */
const GLYPHS = [
  { id: "text", label: "Text", Icon: TextT },
  { id: "image", label: "Image", Icon: ImageIcon },
  { id: "file", label: "File", Icon: File },
  { id: "audio", label: "Audio", Icon: Waveform },
] as const;

function ModalityRow({ supported }: { supported: string[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {GLYPHS.map(({ id, label, Icon }) => {
        const on = supported.includes(id);
        return (
          <span
            key={id}
            title={on ? label : `${label} not supported`}
            className={cn(
              "relative flex size-[18px] items-center justify-center rounded-[5px]",
              on ? "bg-casuro-dark text-casuro-dark-foreground" : "bg-casuro-dark/10 text-casuro-dark/30",
            )}
          >
            <Icon className="size-[10px]" weight={on ? "bold" : "regular"} />
            {!on && <span className="absolute h-px w-[11px] rotate-[-45deg] rounded bg-casuro-dark/25" />}
          </span>
        );
      })}
    </span>
  );
}

/** In use is stronger than enabled and worth its own mark; the switch
 * beside it already says whether a model is available at all. */
function InUseBadge({ uses, className }: { uses: number; className?: string }) {
  if (uses === 0) return null;
  return (
    <span
      title={`${uses} ${uses === 1 ? "task runs" : "tasks run"} on this model`}
      className={cn("shrink-0 rounded-md bg-casuro-green/10 px-1.5 py-px text-[11px] font-medium text-casuro-green", className)}
    >
      In use
    </span>
  );
}

export function ModelRegistry({
  organizationId,
}: {
  organizationId: Id<"organizations"> | null;
}) {
  // 447 rows is a scroll nobody asked for; ten is a screenful.
  const [limit, setLimit] = useState(PAGE);
  // The row a reader opened; the drawer is the same one the cards use.
  const [detail, setDetail] = useState<Doc<"aiModels"> | null>(null);
  // One set per column; an empty set is a column not filtering.
  const [fInput, setFInput] = useState<Set<string>>(new Set());
  const [fOutput, setFOutput] = useState<Set<string>>(new Set());
  const [fState, setFState] = useState<Set<string>>(new Set());
  const [fTier, setFTier] = useState<Set<string>>(new Set());
  const setEnabled = useMutation(api.ai.models.setEnabled);
  // Anyone in the account sees which models are on; its admins switch
  // them. setEnabled enforces it; this only stops offering the switch.
  const { isAdmin } = useIsAdmin();
  const [saving, setSaving] = useState<string | null>(null);

  const toggle = async (modelId: string, next: boolean, name: string) => {
    if (!organizationId) return;
    setSaving(modelId);
    try {
      await setEnabled({ organizationId, modelId, enabled: next });
      toast.success(next ? `${name} enabled` : `${name} disabled`);
    } catch (error) {
      toast.error(
        error instanceof ConvexError && typeof error.data === "string"
          ? error.data
          : "Could not change this model",
      );
    } finally {
      setSaving(null);
    }
  };
  // The table first: an admin here is comparing, and a table compares.
  const [view, setView] = useState<"list" | "grid">("list");
  const [sort, setSort] = useState<Sort>("intelligence");
  const [query, setQuery] = useState("");
  const models = useQuery(api.ai.models.list, { all: true });
  // Which models this organization actually runs on, and how many tasks
  // point at each.
  const inUse = useQuery(api.ai.models.inUse, organizationId ? { organizationId } : "skip");
  const access = useQuery(api.ai.models.access, organizationId ? { organizationId } : "skip");
  /** Whether a row's switch is on for the organization. */
  const isOn = (m: Doc<"aiModels">) => access?.[m.modelId] ?? startsOn(m);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = !models
      ? []
      : !q
        ? models
        : models.filter(
            (m) =>
              m.name.toLowerCase().includes(q) ||
              m.modelId.toLowerCase().includes(q) ||
              m.provider.toLowerCase().includes(q),
          );
    const rows = matched.filter((m) => {
      // A filter asks for all of what was ticked, not any: ticking image
      // and audio means a model that takes both.
      for (const id of fInput) if (!m.inputModalities.includes(id)) return false;
      for (const id of fOutput) if (!m.outputModalities.includes(id)) return false;
      if (fTier.size > 0 && !fTier.has(m.tier ?? "")) return false;
      if (fState.size > 0) {
        const enabled = isOn(m);
        const used = (inUse?.[m.modelId] ?? 0) > 0;
        if (fState.has("enabled") && !enabled) return false;
        if (fState.has("in-use") && !used) return false;
      }
      return true;
    });
    if (sort === "price") rows.sort((a, b) => a.price1mInput + a.price1mOutput - (b.price1mInput + b.price1mOutput));
    if (sort === "name") rows.sort((a, b) => a.name.localeCompare(b.name));
    // "intelligence" is the query's own order: measured first, strongest first.
    return rows;
    // isOn reads access, which is listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isOn is rebuilt each render from these
  }, [models, query, sort, fInput, fOutput, fState, fTier, access, inUse]);

  const page = shown.slice(0, limit);
  const reset = () => setLimit(PAGE);
  const toggleFilter =
    (set: Set<string>, apply: (next: Set<string>) => void) => (id: string) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      apply(next);
      reset();
    };
  const filtering = fInput.size + fOutput.size + fState.size + fTier.size > 0;
  const modalityOptions = MODALITY_OPTIONS.map((id) => ({ id, label: id }));
  const tierOptions = TIER_OPTIONS.map((id) => ({ id, label: id }));

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SettingsSearch value={query} onChange={(value) => { setQuery(value); reset(); }} />
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={sort}
            onChange={(e) => { setSort(e.target.value as Sort); reset(); }}
            aria-label="Sort"
            className="h-9 cursor-pointer appearance-none rounded-full bg-casuro-muted px-3.5 pr-8 text-[12px] text-casuro-dark outline-none focus-visible:ring-2 focus-visible:ring-casuro-dark/15"
            style={{ backgroundImage: "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'><path d='M1 1l4 4 4-4' fill='none' stroke='%231A1A1A' stroke-width='1.5' stroke-linecap='round'/></svg>\")", backgroundRepeat: "no-repeat", backgroundPosition: "right 12px center" }}
          >
            <option value="intelligence">Smartest first</option>
            <option value="price">Cheapest first</option>
            <option value="name">A to Z</option>
          </select>
          <div className="flex h-9 items-center gap-0.5 rounded-full bg-casuro-muted p-1" role="group" aria-label="View">
            {(["grid", "list"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                aria-pressed={view === v}
                title={v === "grid" ? "Cards" : "List"}
                className={cn(
                  "flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors",
                  view === v ? "bg-casuro-dark text-casuro-dark-foreground" : "text-casuro-dark hover:bg-casuro-dark/8",
                )}
              >
                {v === "grid" ? <SquaresFour className="size-3.5" weight="bold" /> : <Rows className="size-3.5" weight="bold" />}
              </button>
            ))}
          </div>
        </div>
      </div>

      {models === undefined ? (
        view === "grid" ? (
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="aspect-[4/3] rounded-[22px]" />
            ))}
          </div>
        ) : (
          // The table, with the content taken out: same slab, same header,
          // same columns, the same ten rows the first page will hold.
          <div className="rounded-[22px] bg-casuro-muted px-2 py-1">
            <div className="flex items-center gap-3 border-b border-casuro-dark/[0.07] px-3 py-2.5">
              <Skeleton className="h-2.5 w-14 rounded" />
              <Skeleton className="ml-auto h-2.5 w-10 rounded" />
              <Skeleton className="h-2.5 w-12 rounded" />
              <Skeleton className="h-2.5 w-12 rounded" />
              <Skeleton className="h-2.5 w-10 rounded" />
              <Skeleton className="h-2.5 w-10 rounded" />
              <Skeleton className="h-2.5 w-14 rounded" />
              <Skeleton className="h-2.5 w-12 rounded" />
            </div>
            {Array.from({ length: PAGE }, (_, i) => (
              <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                <Skeleton className="size-5 shrink-0 rounded" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  {/* Names differ in length; rows of one width read as a
                      table rather than as a list of different things. */}
                  <Skeleton
                    className="h-3 rounded"
                    style={{ width: `${34 + ((i * 29) % 38)}%` }}
                  />
                  <Skeleton className="h-2.5 w-20 rounded" />
                </div>
                <Skeleton className="h-[18px] w-[84px] shrink-0 rounded" />
                <Skeleton className="h-[18px] w-[84px] shrink-0 rounded" />
                <Skeleton className="h-3 w-10 shrink-0 rounded" />
                <Skeleton className="h-3 w-16 shrink-0 rounded" />
                <Skeleton className="h-3 w-12 shrink-0 rounded" />
                <Skeleton className="h-3 w-16 shrink-0 rounded" />
                <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
              </div>
            ))}
          </div>
        )
      ) : shown.length === 0 ? (
        <p className="py-16 text-center text-[13px] text-muted-foreground">
          {query
            ? `No model called "${query}"`
            : "No model matches those filters"}
          {filtering && ". Try loosening one."}
        </p>
      ) : view === "grid" ? (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {page.map((model) => (
            <ModelCard
              key={model._id}
              model={model}
              inUse={inUse?.[model.modelId] ?? 0}
              organizationId={organizationId}
            />
          ))}
        </div>
      ) : (
        <div className={cn(SLAB, "overflow-x-auto bg-casuro-muted px-2 py-1")}>
          <table className="w-full text-[13px]">
            {/* On a phone the table is the model and its switch; the six
                columns between them come back at the sm breakpoint, so a
                reader compares on a wide screen and decides on a narrow one. */}
            <thead>
              <tr className="text-left text-[10px] font-medium tracking-[0.1em] text-muted-foreground uppercase">
                <th className="w-full px-3 py-2.5 font-medium">
                  <FilterMenu
                    label="Model"
                    options={tierOptions}
                    selected={fTier}
                    onToggle={toggleFilter(fTier, setFTier)}
                  />
                </th>
                <th className="hidden w-px px-3 py-2.5 font-medium sm:table-cell">
                  <FilterMenu
                    label="Input"
                    options={modalityOptions}
                    selected={fInput}
                    onToggle={toggleFilter(fInput, setFInput)}
                  />
                </th>
                <th className="hidden w-px px-3 py-2.5 font-medium sm:table-cell">
                  <FilterMenu
                    label="Output"
                    options={modalityOptions}
                    selected={fOutput}
                    onToggle={toggleFilter(fOutput, setFOutput)}
                  />
                </th>
                <th className="hidden w-px px-3 py-2.5 text-right font-medium sm:table-cell">Context</th>
                <th className="hidden w-px px-3 py-2.5 text-right font-medium sm:table-cell">Price</th>
                <th className="hidden w-px px-3 py-2.5 font-medium sm:table-cell">Speed</th>
                <th className="hidden w-px px-3 py-2.5 font-medium sm:table-cell">Reasoning</th>
                <th className="w-px px-3 py-2.5 text-right font-medium">
                  <span className="flex justify-end">
                    <FilterMenu
                      label="Enabled"
                      options={STATE_OPTIONS}
                      selected={fState}
                      onToggle={toggleFilter(fState, setFState)}
                    />
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {page.map((m) => {
                const uses = inUse?.[m.modelId] ?? 0;
                const enabled = isOn(m);
                return (
                  <tr
                    key={m._id}
                    onClick={() => setDetail(m)}
                    className="cursor-pointer transition-colors hover:bg-background/60"
                  >
                    {/* max-w-0: a table cell will not shrink below its
                        content unless told, and the name must truncate
                        rather than push the switch off the slab. */}
                    <td className="max-w-0 px-3 py-2.5">
                      <div className="flex items-center gap-3">
                        <ProviderLogo provider={m.provider} size={opticalSize(m.provider, 20)} />
                        <div className="min-w-0">
                          <p
                            title={m.name}
                            className="flex items-center gap-2 leading-tight font-medium text-casuro-dark"
                          >
                            <span className="truncate">{clipName(m.name)}</span>
                            {/* Beside the name where there is room; under it on a phone. */}
                            <InUseBadge uses={uses} className="hidden sm:inline" />
                          </p>
                          <p className="flex items-center gap-1.5 truncate text-[11px] leading-tight text-muted-foreground">
                            <span className="truncate">
                              {providerName(m.provider)}
                              {m.tier ? ` · ${m.tier[0].toUpperCase()}${m.tier.slice(1)}` : ""}
                            </span>
                            <InUseBadge uses={uses} className="sm:hidden" />
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="hidden px-3 py-2.5 sm:table-cell">
                      <ModalityRow supported={m.inputModalities} />
                    </td>
                    <td className="hidden px-3 py-2.5 sm:table-cell">
                      <ModalityRow supported={m.outputModalities} />
                    </td>
                    <td className="hidden px-3 py-2.5 text-right tabular-nums text-casuro-dark sm:table-cell">{ctx(m.contextLength)}</td>
                    <td className="hidden px-3 py-2.5 text-right whitespace-nowrap tabular-nums text-casuro-dark sm:table-cell">
                      {modelPrice(m.price1mInput)}
                      <span className="mx-1 text-casuro-dark/25">·</span>
                      {modelPrice(m.price1mOutput)}
                    </td>
                    <td className="hidden px-3 py-2.5 whitespace-nowrap sm:table-cell">
                      <span className="inline-flex gap-[2px]">
                        {Array.from({ length: 4 }, (_, i) => (
                          <Lightning key={i} weight="fill" className={cn("size-3", i < steps(m.outputTokensPerSecond, [0, 50, 100, 200]) ? "text-casuro-dark" : "text-casuro-dark/12")} />
                        ))}
                      </span>
                    </td>
                    <td className="hidden px-3 py-2.5 whitespace-nowrap sm:table-cell">
                      <span className="inline-flex gap-[2px]">
                        {Array.from({ length: 5 }, (_, i) => (
                          <Lightbulb key={i} weight="fill" className={cn("size-3", i < steps(m.intelligence, [0, 15, 30, 40, 47]) ? "text-casuro-dark" : "text-casuro-dark/12")} />
                        ))}
                      </span>
                    </td>
                    <td
                      className="px-3 py-2.5 text-right"
                      // The row opens the drawer; the switch is a
                      // different decision and keeps the click.
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Switch
                        checked={enabled}
                        disabled={!isAdmin || !organizationId || saving === m.modelId}
                        onCheckedChange={(next) => void toggle(m.modelId, next, m.name)}
                        aria-label={`${enabled ? "Disable" : "Enable"} ${m.name}`}
                        title={enabled ? "Available to this organization" : "Hidden from every task picker"}
                        className="data-[state=checked]:bg-casuro-green"
                      />
                    </td>
                  </tr>
                );
              })}
              {shown.length > page.length && (
                <tr>
                  <td colSpan={8} className="p-0">
                    <button
                      type="button"
                      onClick={() => setLimit((n) => n + PAGE)}
                      className="w-full cursor-pointer px-3 py-3 text-center text-[13px] font-medium text-casuro-dark transition-colors hover:bg-background/60"
                    >
                      Show {Math.min(PAGE, shown.length - page.length)} more
                      <span className="ml-1.5 font-normal text-muted-foreground">
                        of {shown.length - page.length}
                      </span>
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {detail && (
        <ModelDetails
          model={detail}
          organizationId={organizationId}
          open
          onOpenChange={(o) => !o && setDetail(null)}
        />
      )}

      {view === "grid" && shown.length > page.length && (
        <div className="flex justify-center pt-1">
          <Button
            variant="secondary"
            onClick={() => setLimit((n) => n + PAGE)}
            className="h-9 rounded-full bg-casuro-muted px-5 text-[13px] font-medium text-casuro-dark shadow-none hover:bg-casuro-dark/10"
          >
            Show {Math.min(PAGE, shown.length - page.length)} more
            <span className="ml-1.5 font-normal text-muted-foreground">
              of {shown.length - page.length}
            </span>
          </Button>
        </div>
      )}
    </section>
  );
}
