"use client";

import { useState } from "react";
import { X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

// What the builder asks its owner while it works (its ask_owner tool,
// apps/agents/flue micro-app-builder.ts): a choice or two that would change
// the result, each with a few options. The builder does not wait: it goes
// on with its own best guess, so the card is an offer, not a gate. A pick
// is sent as an ordinary message, which reaches the builder at its next
// step; typing an answer in the message box does the same.

import { answerText, type OpenAsk } from "./builder-questions-logic";

export function BuilderQuestions({
  ask,
  working,
  onAnswer,
  onDismiss,
}: {
  ask: OpenAsk;
  /** Whether the builder is still at work: it changes what a pick will do. */
  working: boolean;
  onAnswer: (text: string) => void;
  onDismiss: () => void;
}) {
  const [picks, setPicks] = useState<Record<number, string>>({});
  const single = ask.questions.length === 1;
  const picked = Object.keys(picks).length;

  const pick = (index: number, label: string) => {
    if (single) {
      onAnswer(answerText(ask.questions, { 0: label }));
      return;
    }
    setPicks((current) => {
      const next = { ...current };
      if (next[index] === label) delete next[index];
      else next[index] = label;
      return next;
    });
  };

  return (
    <div className="rounded-2xl bg-casuro-muted p-3">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {working
            ? "The builder is going ahead with its own pick. Choose to steer it, or ignore this."
            : "The builder went with its own pick. Choose another and it changes the app."}
        </p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss the builder's questions"
          className="-mt-0.5 -mr-0.5 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-black/5 hover:text-casuro-dark"
        >
          <X className="size-3" />
        </button>
      </div>
      <div className="mt-2.5 space-y-3">
        {ask.questions.map((q, index) => (
          <fieldset key={index} className="min-w-0">
            <legend className="text-[13px] font-medium text-casuro-dark">{q.question}</legend>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {q.options.map((option) => {
                const on = picks[index] === option.label;
                return (
                  <button
                    key={option.label}
                    type="button"
                    aria-pressed={on}
                    title={option.hint}
                    onClick={() => pick(index, option.label)}
                    className={cn(
                      "inline-flex min-h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-left text-xs transition-colors",
                      on ? "bg-casuro-dark text-casuro-dark-foreground" : "bg-background text-casuro-dark hover:bg-background/60",
                    )}
                  >
                    {option.colors && option.colors.length > 0 ? (
                      <span className="flex shrink-0 -space-x-1" aria-hidden>
                        {option.colors.map((color, i) => (
                          <span
                            key={i}
                            className="size-3.5 rounded-full ring-1 ring-casuro-dark/10"
                            style={{ backgroundColor: color }}
                          />
                        ))}
                      </span>
                    ) : null}
                    <span className="min-w-0 truncate">{option.label}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>
      {single ? null : (
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            disabled={picked === 0}
            onClick={() => onAnswer(answerText(ask.questions, picks))}
            className="inline-flex h-7 cursor-pointer items-center rounded-full bg-casuro-dark px-3 text-xs font-medium text-casuro-dark-foreground transition-opacity disabled:cursor-default disabled:opacity-40"
          >
            Send {picked > 1 ? `${picked} answers` : "answer"}
          </button>
        </div>
      )}
    </div>
  );
}
