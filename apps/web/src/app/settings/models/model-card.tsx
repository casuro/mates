"use client";

import { useState } from "react";
import { ArrowUpRight } from "@phosphor-icons/react/ssr";
import type { Doc, Id } from "../../../../convex/_generated/dataModel";
import { ProviderLogo, opticalSize, providerName } from "@/components/ai/provider-logo";
import { modelPrice, shortModelName } from "@/lib/mate-chat/model-facts";
import { ModelDetails } from "./model-details";
import { startsOn } from "../../../../convex/lib/ai/dynamicModels";

// A model as a product, on one surface. The maker's mark in the air, the
// name and the price on the floor, and the card itself is the button.
// Every stat is one tap away in the sheet, where it can be read without
// competing with the next card.

type Model = Doc<"aiModels">;

export function ModelCard({
  model,
  inUse = 0,
  organizationId,
}: {
  model: Model;
  inUse?: number;
  organizationId: Id<"organizations"> | null;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      {/* One surface. The mark sits in the air above; the words sit on
          the floor. The card is the button, so nothing else has to be. */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${shortModelName(model.name)} details`}
        className="group relative flex aspect-[4/3] w-full cursor-pointer flex-col rounded-[22px] bg-casuro-muted p-5 text-left ring-1 ring-casuro-dark/[0.04] transition-colors duration-150 ring-inset hover:bg-casuro-muted-strong focus-visible:ring-2 focus-visible:ring-casuro-dark/20 focus-visible:outline-none"
      >
        {/* "Enabled" is the catalog: anyone here may choose it. "In use"
            is stronger and implies it, so only the stronger shows. */}
        {inUse > 0 ? (
          <span
            title={`${inUse} ${inUse === 1 ? "task runs" : "tasks run"} on this model`}
            className="absolute top-4 left-4 rounded-full bg-casuro-green/12 px-2 py-0.5 text-[11px] font-medium text-casuro-green"
          >
            In use
          </span>
        ) : startsOn(model) ? (
          <span
            title="Anyone in this organization can choose this model"
            className="absolute top-4 left-4 rounded-full bg-casuro-cyan/25 px-2 py-0.5 text-[11px] font-medium text-[#2E7C8C] dark:text-casuro-cyan"
          >
            Enabled
          </span>
        ) : null}

        <ArrowUpRight
          weight="bold"
          className="absolute top-4 right-4 size-[15px] text-casuro-dark/50 opacity-0 transition-opacity duration-150 group-hover:opacity-100"
        />

        {/* A touch above centre: the two lines below have visual weight,
            and true centre reads as low. */}
        <div className="-mt-1 flex flex-1 items-center justify-center">
          <ProviderLogo provider={model.provider} size={opticalSize(model.provider, 54)} />
        </div>

        <div className="flex items-end justify-between gap-4">
          <div className="min-w-0">
            <h3 className="truncate text-[15px] leading-[1.2] font-semibold tracking-[-0.01em] text-casuro-dark">
              {shortModelName(model.name)}
            </h3>
            <p className="mt-[3px] truncate text-[12px] leading-none text-muted-foreground">
              {providerName(model.provider)}
              {model.tier && (
                <>
                  <span className="mx-1.5 text-casuro-dark/20">·</span>
                  <span className="capitalize">{model.tier}</span>
                </>
              )}
            </p>
          </div>
          <p className="shrink-0 text-right text-[14px] leading-[1.2] font-semibold tabular-nums text-casuro-dark">
            {model.price1mInput === 0 && model.price1mOutput === 0 ? (
              "Free"
            ) : (
              <>
                {modelPrice(model.price1mInput)}
                <span className="mx-1 font-normal text-casuro-dark/25">·</span>
                {modelPrice(model.price1mOutput)}
                <span className="ml-1 text-[11px] font-normal text-muted-foreground">/1M</span>
              </>
            )}
          </p>
        </div>
      </button>

      <ModelDetails
        model={model}
        organizationId={organizationId}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
