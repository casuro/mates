"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { toast } from "sonner";
import { ArrowCounterClockwise, Warning } from "@phosphor-icons/react/ssr";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ModelSelect } from "./model-select";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings/kit";

// The kinds of work the platform does, each a row that says what it
// runs on and opens the models for its tasks. Anyone in the organization
// can read them; its admins choose (convex/lib/ai/settings.ts says which).

type TaskCard = {
  /** A registry group key (convex/lib/ai/registry.ts). */
  key: string;
  title: string;
  blurb: string;
  /** How many tasks the group holds, so the skeleton matches its shape. */
  tasks: number;
};

const CARDS: TaskCard[] = [
  { key: "generation", tasks: 2, title: "Content", blurb: "Mate drafts and the Home greeting" },
];

export function TaskCards({ organizationId }: { organizationId: Id<"organizations"> | null }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const active = CARDS.find((c) => c.key === openKey) ?? null;
  const config = useQuery(api.lib.ai.settings.getEffectiveModelConfig, organizationId ? { organizationId } : "skip");
  const canEdit = config?.canEdit ?? false;

  /** What a kind of work runs on, in a few words. */
  const summary = (key: string) => {
    const group = config?.groups.find((g) => g.key === key);
    if (!group) return null;
    if (group.override) return config?.catalog.find((m) => m.id === group.override)?.label ?? group.override;
    const changed = group.sites.filter((site) => site.override).length;
    return changed > 0 ? `${changed} of ${group.sites.length} tasks changed` : "Defaults";
  };

  return (
    <SettingsSection label="Model for each kind of work">
      <SettingsCard>
        {CARDS.map((card) => (
          <SettingsRow key={card.key} title={card.title} description={card.blurb}>
            {config === undefined ? (
              <Skeleton className="h-4 w-28 rounded" />
            ) : (
              <span className="text-[13px] text-casuro-dark/55">{summary(card.key)}</span>
            )}
            <Button
              variant="outline"
              size="sm"
              className="h-8 rounded-lg border-casuro-dark/10 px-3 text-[13px] font-medium shadow-none"
              onClick={() => setOpenKey(card.key)}
            >
              {canEdit ? "Choose" : "View"}
            </Button>
          </SettingsRow>
        ))}
      </SettingsCard>

      {/* Only the row in use gets a dialog: one for every row mounted at
          once is a set of state each for one open panel. */}
      {active && (
        <TaskDialog
          card={active}
          organizationId={organizationId}
          open
          onOpenChange={(o) => !o && setOpenKey(null)}
        />
      )}
    </SettingsSection>
  );
}

function TaskDialog({
  card,
  organizationId,
  open,
  onOpenChange,
}: {
  card: TaskCard;
  organizationId: Id<"organizations"> | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const config = useQuery(
    api.lib.ai.settings.getEffectiveModelConfig,
    organizationId && open ? { organizationId } : "skip",
  );
  const setOverride = useMutation(api.lib.ai.settings.setOverride);
  const clearOverride = useMutation(api.lib.ai.settings.clearOverride);
  const [pending, setPending] = useState<string | null>(null);

  const group = config?.groups.find((g) => g.key === card.key);
  // The server decides; this only stops offering what it would refuse.
  const canEdit = config?.canEdit ?? false;

  async function apply(key: string, model: string | null, label: string) {
    if (!organizationId) return;
    setPending(key);
    try {
      if (model === null) {
        await clearOverride({ organizationId, key });
        toast.success(`${label} reset`);
      } else {
        await setOverride({ organizationId, key, model });
        toast.success(`${label} updated`);
      }
    } catch (error) {
      // ConvexError.data is the clean application message (why a model was
      // rejected); error.message would carry the server wrapper text.
      toast.error(
        error instanceof ConvexError && typeof error.data === "string"
          ? error.data
          : "Could not update the model",
      );
    } finally {
      setPending(null);
    }
  }

  const labelFor = (id: string) => config?.catalog.find((m) => m.id === id)?.label ?? id;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // A tall panel scaled from 95% reads as a lurch. Neutralise the
        // zoom and let it rise a couple of pixels instead.
        className="max-h-[85vh] gap-0 overflow-hidden rounded-2xl p-0 duration-150 data-[state=closed]:zoom-out-100 data-[state=closed]:slide-out-to-bottom-1 data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-bottom-1 sm:max-w-lg"
      >
        <DialogHeader className="space-y-1 px-5 pt-5 pb-4 text-left">
          <DialogTitle className="text-[17px] leading-tight font-semibold text-casuro-dark">
            {card.title}
          </DialogTitle>
          {/* Two lines of room either way, so the body below does not
              move when the real description replaces the card's. */}
          <DialogDescription className="min-h-[40px] text-[13px] leading-relaxed">
            {group?.description ?? card.blurb}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[calc(85vh-7rem)] overflow-y-auto px-5 pb-5">
        {!organizationId ? (
          <p className="text-sm text-muted-foreground">
            Select an organization to configure its models.
          </p>
        ) : group === undefined ? (
          // The same shape as the loaded panel, down to the row count, so
          // arriving content fills it rather than pushing it around.
          <div aria-busy="true">
            <Skeleton className="h-[60px] rounded-xl" />
            <Skeleton className="mt-5 mb-1 ml-1 h-3 w-16 rounded" />
            <div className="divide-y divide-border/50">
              {Array.from({ length: card.tasks }, (_, i) => (
                <div key={i} className="flex items-center justify-between gap-3 py-2.5 pl-1">
                  <Skeleton
                    className="h-3.5 rounded"
                    // Task names vary, and rows of one width read as a
                    // table rather than as a list of different things.
                    style={{ width: `${40 + ((i * 37) % 45)}%` }}
                  />
                  <Skeleton className="h-8 w-[150px] rounded-md" />
                </div>
              ))}
            </div>
          </div>
        ) : (
          <TooltipProvider delayDuration={200}>
            {/* The decision most people came to make, stated plainly and
                first. Setting it is what the rows beneath then follow. */}
            <div
              className={cn(
                "flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 transition-colors",
                group.override ? "bg-casuro-dark/[0.06]" : "bg-casuro-muted",
              )}
            >
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-casuro-dark">
                  One model for all {group.sites.length}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {group.override
                    ? "Every task below follows this"
                    : "Or leave each task on its own"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <ModelSelect
                  value={group.override}
                  effectiveLabel="Choose"
                  inheritLabel="Per task"
                  options={group.selectable}
                  disabled={!canEdit || pending === group.key}
                  onChange={(model) => apply(group.key, model, group.label)}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Reset ${group.label}`}
                  disabled={pending === group.key}
                  onClick={() => apply(group.key, null, group.label)}
                  className={cn("size-8", (!group.override || !canEdit) && "invisible")}
                >
                  <ArrowCounterClockwise className="size-3.5" />
                </Button>
              </div>
            </div>

            <p className="mt-5 mb-1 px-1 text-[11px] font-medium tracking-[0.1em] text-muted-foreground/80 uppercase">
              {group.override ? "Exceptions" : "Each task"}
            </p>

            <div className="divide-y divide-border/50">
              {group.sites.map((site) => (
                <div
                  key={site.key}
                  className="flex items-center justify-between gap-3 py-2.5 pl-1"
                >
                  <div className="min-w-0">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="block w-fit max-w-full truncate text-[13px] text-casuro-dark">
                          {site.label}
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="right" className="max-w-xs">
                        {site.description}
                      </TooltipContent>
                    </Tooltip>
                    {site.ignoredOverride && (
                      <span className="mt-0.5 flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                        <Warning className="size-3 shrink-0" />
                        {site.ignoredOverride.reason}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center">
                    {!canEdit ? (
                      <span className="px-2 text-[13px] text-muted-foreground">{labelFor(site.effectiveModel)}</span>
                    ) : !site.perOrg ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="px-2 text-[13px] text-muted-foreground">
                            {labelFor(site.effectiveModel)}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="left" className="max-w-xs">
                          Runs outside your organization, so it always uses the default model.
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <>
                        <ModelSelect
                          bare
                          value={site.override}
                          effectiveLabel={labelFor(site.effectiveModel)}
                          inheritLabel={group.override ? "Follow group" : "Default"}
                          options={site.selectable}
                          disabled={pending === site.key}
                          onChange={(model) => apply(site.key, model, site.label)}
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Reset ${site.label}`}
                          disabled={pending === site.key}
                          onClick={() => apply(site.key, null, site.label)}
                          className={cn("size-8", !site.override && "invisible")}
                        >
                          <ArrowCounterClockwise className="size-3.5" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </TooltipProvider>
        )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
