"use client";

import { CardComponentProps } from "nextstepjs";
import { Button } from "@/components/ui/button";

export function TourCard({
  step,
  currentStep,
  totalSteps,
  nextStep,
  prevStep,
  skipTour,
  arrow,
}: CardComponentProps) {
  // Skipped while the next page was still opening: the library draws the card once more, for no step.
  if (!step) return null;

  const isFirst = currentStep === 0;
  const isLast = currentStep === totalSteps - 1;

  return (
    <div className="w-[360px] max-w-[90vw] rounded-2xl border bg-popover p-5 shadow-xl">
      <div className="flex items-center gap-2">
        {step.icon && <span className="text-lg leading-none">{step.icon}</span>}
        <h3 className="text-base font-semibold text-casuro-dark">
          {step.title}
        </h3>
      </div>

      <div className="mt-2 text-sm text-muted-foreground leading-relaxed">
        {step.content}
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        <span className="text-[11px] text-muted-foreground tabular-nums whitespace-nowrap">
          {currentStep + 1} of {totalSteps}
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          {!isLast && skipTour && (
            <Button
              variant="ghost"
              size="sm"
              className="rounded-full text-muted-foreground cursor-pointer"
              onClick={skipTour}
            >
              Skip
            </Button>
          )}
          {!isFirst && (
            <Button
              variant="outline"
              size="sm"
              className="rounded-full cursor-pointer"
              onClick={prevStep}
            >
              Back
            </Button>
          )}
          <Button
            size="sm"
            className="rounded-full bg-casuro-dark text-casuro-dark-foreground hover:bg-casuro-dark/90 cursor-pointer"
            onClick={nextStep}
          >
            {isFirst ? "Take the tour" : isLast ? "Finish" : "Next"}
          </Button>
        </div>
      </div>

      {/* The library's arrow is filled with the text colour around it, which
          on this card is dark. It points out of the card, so it takes the
          card's own colour and reads as part of it. */}
      <span className="text-popover">{arrow}</span>
    </div>
  );
}
