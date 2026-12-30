import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, CircleCheck, Copy, Refresh } from "./icons";
import { Button, IconButton, PlanMark } from "./kit";
import { ServerMark, useSignIn } from "./Account";
import { cloudName } from "./cloud";
import { AGENTS, attempt, cn, complain } from "./lib";
import type { Agent, AgentStatus, State } from "./types";

const ALL: Agent[] = ["claude", "codex"];

/** The web's settings card: one hairline round it, and one between its rows. */
export const cardClass = "divide-y divide-line overflow-hidden rounded-lg border border-line";

export function CopyLine({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1500); return () => clearTimeout(t); }, [done]);
  return (
    <span className="flex h-7 min-w-0 flex-1 items-center rounded-md bg-casuro-muted pr-px pl-2.5">
      <code data-selectable className="min-w-0 flex-1 truncate font-mono text-[12px]">{text}</code>
      <IconButton label={done ? "Copied" : "Copy"} onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true), complain)}>{done ? <Check size={15} /> : <Copy size={15} />}</IconButton>
    </span>
  );
}

/** What is wrong in a few words, in fewer for the end of a row, and what puts it right. The reasons are those of electron/agents. */
export function trouble(status: AgentStatus): { words: string; short: string; fix: "install" | "signIn" | "help" } {
  if (!status.installed) return { words: "Not installed", short: "Not installed", fix: "install" };
  if (/with a key/i.test(status.reason ?? "")) return { words: "Signed in with a key, not a plan", short: "No plan", fix: "signIn" };
  if (!status.reason || /not signed in/i.test(status.reason)) return { words: "Not signed in", short: "Not signed in", fix: "signIn" };
  return { words: status.reason, short: "Not ready", fix: "help" };
}

/** One plan as it really is on this computer, and the one thing to do about it. */
function PlanRow({ agent, status }: { agent: Agent; status: AgentStatus | null }) {
  const a = AGENTS[agent], wrong = status && !status.ok ? trouble(status) : null;
  return (
    <li className="px-3 py-1.5">
      <div className="flex min-h-7 items-center gap-2">
        <PlanMark agent={agent} size={16} />
        <span className="shrink-0">{a.name}</span>
        <span className="flex min-w-0 flex-1 items-center gap-1 text-[12px] text-casuro-dark/65">
          {!status ? <span className="shimmer">Checking</span> : wrong ? <span className="truncate" title={wrong.words}>{wrong.words}</span> : <><CircleCheck size={15} className="text-(--going)" />Ready</>}
        </span>
        {wrong && wrong.fix !== "signIn" && (
          <Button kind="quiet" small onClick={() => void attempt(window.api.openLink(wrong.fix === "install" ? a.install : a.help))}>{wrong.fix === "install" ? `Get ${a.program}` : "Help"}<ArrowUpRight size={13} /></Button>
        )}
      </div>
      {wrong?.fix === "signIn" && (
        <div className="mt-0.5 mb-1 flex items-center gap-2 pl-6">
          <span className="shrink-0 text-[12px] text-casuro-dark/65">Paste into Terminal</span><CopyLine text={a.signIn} />
        </div>
      )}
    </li>
  );
}

/** Looks at both plans again: when asked, and as someone who went to Terminal to sign in comes back. */
export function usePlans(agents: State["agents"]) {
  const [asked, setAsked] = useState(false), last = useRef(agents);
  if (agents) last.current = agents;
  const check = useCallback(async () => { setAsked(true); await attempt(window.api.checkAgents()); setAsked(false); }, []);
  const known = last.current, unready = !!known && ALL.some((a) => !known[a].ok);
  useEffect(() => {
    if (!unready) return;
    const back = () => void window.api.checkAgents().catch(() => {});
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [unready]);
  // What was found last stays in view while it is looked at again.
  return { known, checking: asked || !agents, check };
}

export function CheckAgain({ checking, onCheck, className }: { checking: boolean; onCheck: () => void; className?: string }) {
  return <Button kind="plain" small disabled={checking} onClick={onCheck} className={className}><Refresh size={15} className={cn(checking && "animate-spin")} />Check again</Button>;
}

/** On the home screen while there is nothing a mate could run on. */
export function Setup({ state }: { state: State }) {
  const { known, checking, check } = usePlans(state.agents), sign = useSignIn(state);
  return (
    <section aria-label="What should your mates run on?" className="text-foreground">
      <h2 className="mb-2 px-0.5 text-xs leading-4 text-muted-foreground">What should your mates run on?</h2>
      <ul className={cardClass}>
        <li className="flex min-h-10 items-center gap-2 px-3 py-1.5">
          <ServerMark state={state} size={16} /><span className="max-w-[45%] shrink-0 truncate">{cloudName(state)}</span>
          <span aria-live="polite" className="min-w-0 flex-1 truncate text-[12px] text-casuro-dark/65">{sign.waiting ? "Finish in your browser" : "Not signed in"}</span>
          {sign.waiting && <Button kind="plain" small onClick={sign.cancel}>Cancel</Button>}
          <Button kind={sign.waiting ? "quiet" : "main"} small onClick={sign.start}>{sign.waiting ? "Open again" : "Sign in"}</Button>
        </li>
        {ALL.map((a) => <PlanRow key={a} agent={a} status={known?.[a] ?? null} />)}
      </ul>
      <CheckAgain checking={checking} onCheck={() => void check()} className="mt-2 ml-0.5" />
    </section>
  );
}
