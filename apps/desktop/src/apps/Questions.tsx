import { useState } from "react";
import { X } from "../icons";
import { Button, IconButton } from "../kit";
import { attempt, cn } from "../lib";
import type { AppAsk } from "../types";

/** What the builder asks while it works. It goes on with its own pick, so this is an offer: one question is answered by a press, several are sent together. */
export function Questions({ appId, ask }: { appId: string; ask: AppAsk }) {
  const [picks, setPicks] = useState<Record<number, string>>({}), [busy, setBusy] = useState(false);
  const single = ask.questions.length === 1, picked = Object.keys(picks).length;
  const answer = async (what: Record<number, string> | null) => { if (busy) return; setBusy(true); if (!(await attempt(window.api.apps.answer(appId, ask.id, what)))) setBusy(false); };
  const pick = (at: number, label: string) => {
    if (single) { void answer({ 0: label }); return; }
    setPicks(({ [at]: was, ...rest }) => (was === label ? rest : { ...rest, [at]: label }));
  };
  return (
    <section aria-label="The builder asks" className="appear relative mb-2 space-y-3 rounded-xl border border-chat-user-border bg-chat-user-surface p-3">
      {/* The first question ends before it. */}
      <IconButton label="Dismiss" disabled={busy} onClick={() => void answer(null)} className="absolute top-2 right-2"><X size={14} /></IconButton>
      {ask.questions.map((q, at) => (
        <fieldset key={at} className="min-w-0">
          <legend data-selectable className={cn("font-medium [overflow-wrap:anywhere]", at === 0 && "pr-7")}>{q.question}</legend>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {q.options.map((o) => (
              <button key={o.label} type="button" aria-pressed={picks[at] === o.label} title={o.hint} disabled={busy} onClick={() => pick(at, o.label)}
                className="inline-flex min-h-[26px] max-w-full items-center gap-1.5 rounded-[13px] border border-input bg-chat-pane px-2.5 py-0.5 text-left text-xs font-medium transition-colors hover:bg-tint/10 disabled:opacity-50 aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground">
                {!!o.colors?.length && <span aria-hidden className="-ml-1 flex shrink-0 -space-x-1">{o.colors.map((c, i) => <span key={i} className="size-3.5 rounded-full ring-1 ring-foreground/15" style={{ backgroundColor: c }} />)}</span>}
                <span className="min-w-0 truncate">{o.label}</span>
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      {!single && <div className="flex justify-end"><Button small disabled={!picked || busy} onClick={() => void answer(picks)}>{picked > 1 ? `Send ${picked} answers` : "Send answer"}</Button></div>}
    </section>
  );
}
