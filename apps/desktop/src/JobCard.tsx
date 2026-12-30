import { useId, useState } from "react";
import { ChevronDown } from "./icons";
import { cn, elapsed, firstLine, useNow } from "./lib";
import { Prose } from "./Prose";
import { JobBadge } from "./projects/StatusBadge";
import { agentWho, WhoMark } from "./projects/WhoMark";
import type { OutsideJob } from "./types";

/** A task an outside agent got from a mate, as on the web (components/mates/outside-chat-card.tsx). Its result is drawn as a message is; what was sent, and why it failed, are plain text. */
export function JobCard({ job }: { job: OutsideJob }) {
  const [open, setOpen] = useState(false), id = useId();
  const working = job.state === "working" && job.startedAt !== undefined, now = useNow(1000, working);
  const texts = ([["Task", job.task], ["Result", job.result], ["Reason", job.reason]] as const).filter(([, text]) => text?.trim());
  const why = job.state === "failed" || job.state === "rejected" ? job.reason || firstLine(job.result ?? "") : "";
  return (
    <section aria-label={`${job.agent}: ${job.title}`} className="w-full max-w-[440px] rounded-xl bg-tint/6">
      <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)} className="flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left">
        <WhoMark who={agentWho(job)} size={20} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-chat-foreground-strong">
            <span className="min-w-0 truncate font-medium">{job.agent}</span>
            <span aria-live="polite" className="flex shrink-0"><JobBadge job={job} /></span>
            {working && <span className="shrink-0 text-xs text-chat-foreground-faint tabular-nums">{elapsed(now - job.startedAt!)}</span>}
          </span>
          {!open && <span className="block truncate">{job.title}</span>}
          {!open && why && <span className="mt-0.5 line-clamp-2 text-xs leading-4 text-chat-foreground-faint [overflow-wrap:anywhere]">{why}</span>}
        </span>
        <ChevronDown size={14} className={cn("mt-[3px] shrink-0 text-chat-foreground-faint transition-transform duration-150", open && "rotate-180")} />
      </button>
      {open && (
        <div id={id} className="space-y-2.5 px-3 pb-3">
          {texts.map(([label, text]) => (
            <div key={label}>
              <p className="text-xs leading-4 text-chat-foreground-faint">{label}</p>
              <div data-selectable tabIndex={0} role="group" aria-label={label} className="max-h-72 overflow-y-auto rounded-sm [overflow-wrap:anywhere]">{label === "Result" ? <Prose text={text!} /> : <span className="whitespace-pre-wrap">{text}</span>}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
