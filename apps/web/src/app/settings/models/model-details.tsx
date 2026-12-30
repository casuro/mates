"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { toast } from "sonner";
import {
  Check,
  File,
  Image as ImageIcon,
  Lightbulb,
  Lightning,
  TextT,
  Waveform,
} from "@phosphor-icons/react/ssr";
import { api } from "../../../../convex/_generated/api";
import type { Doc, Id } from "../../../../convex/_generated/dataModel";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { startsOn } from "../../../../convex/lib/ai/dynamicModels";
import { OFFERS_ROUTER } from "../../../../convex/lib/ai/editionModels";
import { cn } from "@/lib/utils";
import { modelPrice, reasoningRating, shortModelName, speedRating } from "@/lib/mate-chat/model-facts";
import { ProviderLogo, providerAccent, providerName } from "@/components/ai/provider-logo";

// Everything about one model, and the one decision an admin makes here:
// whether people in this organization may point a task at it.

type Model = Doc<"aiModels">;

const MODALITIES = [
  { id: "text", label: "Text", Icon: TextT },
  { id: "image", label: "Image", Icon: ImageIcon },
  { id: "file", label: "File", Icon: File },
  { id: "audio", label: "Audio", Icon: Waveform },
] as const;

function Meter({ filled, of, Icon, size = 13 }: { filled: number; of: number; Icon: typeof Lightning; size?: number }) {
  return (
    <span className="inline-flex items-center gap-[3px]">
      {Array.from({ length: of }, (_, i) => (
        <Icon
          key={i}
          weight="fill"
          style={{ width: size, height: size }}
          className={i < filled ? "text-casuro-dark" : "text-casuro-dark/12"}
        />
      ))}
    </span>
  );
}

function Modalities({ supported, size = 22 }: { supported: string[]; size?: number }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {MODALITIES.map(({ id, label, Icon }) => {
        const on = supported.includes(id);
        return (
          <span
            key={id}
            title={on ? label : `${label} not supported`}
            style={{ width: size, height: size }}
            className={cn(
              "relative flex items-center justify-center rounded-md",
              on ? "bg-casuro-dark text-casuro-dark-foreground" : "bg-casuro-dark/6 text-casuro-dark/25",
            )}
          >
            <Icon style={{ width: size * 0.55, height: size * 0.55 }} weight={on ? "bold" : "regular"} />
            {!on && <span className="absolute h-px w-[65%] rotate-[-45deg] rounded bg-casuro-dark/25" />}
          </span>
        );
      })}
    </span>
  );
}

function Stat({ label, caption, children, muted = false }: { label: string; caption: string; children: React.ReactNode; muted?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl bg-casuro-muted px-3 py-4 text-center">
      <span className="text-[10px] font-medium tracking-[0.1em] text-muted-foreground/80 uppercase">{label}</span>
      <div className="flex h-6 items-center justify-center">{children}</div>
      <span className={cn("w-full truncate text-[12px]", muted ? "text-muted-foreground/60" : "text-casuro-dark")}>{caption}</span>
    </div>
  );
}

export function ModelDetails({
  model,
  organizationId,
  open,
  onOpenChange,
}: {
  model: Model;
  organizationId: Id<"organizations"> | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const speed = speedRating(model.outputTokensPerSecond);
  const reasoning = reasoningRating(model.intelligence);
  const accent = providerAccent(model.provider);
  const access = useQuery(
    api.ai.models.access,
    organizationId && open ? { organizationId } : "skip",
  );
  const setEnabled = useMutation(api.ai.models.setEnabled);
  const [saving, setSaving] = useState(false);
  // A row exists only where someone decided otherwise.
  const enabled = access?.[model.modelId] ?? startsOn(model);

  const toggle = async () => {
    if (!organizationId) return;
    setSaving(true);
    try {
      await setEnabled({ organizationId, modelId: model.modelId, enabled: !enabled });
      toast.success(
        enabled
          ? `${shortModelName(model.name)} is no longer available`
          : `${shortModelName(model.name)} is available to this organization`,
      );
    } catch (error) {
      toast.error(
        error instanceof ConvexError && typeof error.data === "string"
          ? error.data
          : "Could not change this model",
      );
    } finally {
      setSaving(false);
    }
  };

  const fmt = (n: number | undefined, d = 1) => (n === undefined ? "—" : n.toFixed(d));
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader className="pb-2">
          <div className="flex items-center gap-3">
            <ProviderLogo provider={model.provider} size={36} />
            <div className="min-w-0">
              <p className="text-[12px] font-medium" style={{ color: accent }}>{providerName(model.provider)}</p>
              <SheetTitle className="truncate text-lg">{shortModelName(model.name)}</SheetTitle>
            </div>
          </div>
          <SheetDescription className="font-mono text-[11px]">{model.modelId}</SheetDescription>
        </SheetHeader>

        <div className="space-y-5 px-4 pb-8">
          {organizationId && (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-casuro-muted px-3.5 py-3">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-casuro-dark">
                  {enabled ? "Available to this organization" : "Not available"}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {enabled ? "Anyone here can point a task at it" : "Hidden from every task picker"}
                </p>
              </div>
              <Button
                size="sm"
                disabled={saving}
                variant={enabled ? "secondary" : "default"}
                onClick={() => void toggle()}
                className="h-8 shrink-0 rounded-full px-4 text-[12px]"
              >
                {enabled ? (
                  <>
                    <Check className="mr-1 size-3" weight="bold" />
                    Enabled
                  </>
                ) : (
                  "Enable"
                )}
              </Button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <Stat label="Input" caption={MODALITIES.filter((m) => model.inputModalities.includes(m.id)).map((m) => m.label).join(", ") || "Text"}>
              <Modalities supported={model.inputModalities} size={22} />
            </Stat>
            <Stat label="Output" caption={MODALITIES.filter((m) => model.outputModalities.includes(m.id)).map((m) => m.label).join(", ") || "Text"}>
              <Modalities supported={model.outputModalities} size={22} />
            </Stat>
            <Stat label="Speed" caption={speed ? `${speed.label} · ${Math.round(model.outputTokensPerSecond ?? 0)} tok/s` : "Not rated"} muted={!speed}>
              <Meter filled={speed?.filled ?? 0} of={4} Icon={Lightning} size={15} />
            </Stat>
            <Stat label="Reasoning" caption={reasoning ? `${reasoning.label} · index ${fmt(model.intelligence)}` : "Not rated"} muted={!reasoning}>
              <Meter filled={reasoning?.filled ?? 0} of={5} Icon={Lightbulb} size={15} />
            </Stat>
          </div>

          <dl className="divide-y divide-border/60 rounded-2xl border border-border/60 text-[13px]">
            {[
              ["Input price", `${modelPrice(model.price1mInput)} / 1M`],
              ["Output price", `${modelPrice(model.price1mOutput)} / 1M`],
              ...(model.price1mCacheRead !== undefined ? [["Cache read", `${modelPrice(model.price1mCacheRead)} / 1M`]] : []),
              ["Context window", model.contextLength ? `${model.contextLength.toLocaleString()} tokens` : "—"],
              ["Max output", model.maxCompletionTokens ? `${model.maxCompletionTokens.toLocaleString()} tokens` : "—"],
              ["Intelligence index", fmt(model.intelligence)],
              ["Cost per task", model.costPerTask !== undefined ? `$${model.costPerTask.toFixed(4)}` : "—"],
              ["Coding index", fmt(model.codingIndex)],
              ["Math index", fmt(model.mathIndex)],
              ["Time to first token", model.timeToFirstTokenSeconds !== undefined ? `${model.timeToFirstTokenSeconds.toFixed(2)}s` : "—"],
              ["Tools", model.supportsTools ? "Yes" : "No"],
              ["Reasoning control", model.supportsReasoning ? "Yes" : "No"],
              ["Structured output", model.supportsStructuredOutputs ? "Yes" : "No"],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between px-3.5 py-2.5">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="font-medium tabular-nums text-casuro-dark">{v}</dd>
              </div>
            ))}
          </dl>

          <p className="text-[11px] text-muted-foreground/70">
            Cost per task prices one typical turn: 12,000 tokens in, 800 out.
            {OFFERS_ROUTER && " It is what the Mates Auto router weighs against the intelligence index when it picks a model."}
          </p>

          {model.description && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">{model.description}</p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
