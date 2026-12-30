import { useEffect, useState, type ReactNode } from "react";
import { ServerMark, useSignIn } from "../Account";
import { BlockedButton } from "../BlockedButton";
import { STARTERS } from "../Chat";
import { cloudName } from "../cloud";
import { ArrowUpRight } from "../icons";
import { areaClass, Button, inputClass, PlanMark } from "../kit";
import { AGENTS, attempt, cn, complain } from "../lib";
import { FacePicker, startBlank, useNewMate } from "../MateForm";
import { open } from "../panes";
import { CopyLine, trouble, usePlans } from "../Plan";
import { write } from "../Prompt";
import { isIn, TOOLS } from "../RunsOn";
import type { Agent, State } from "../types";

/** The window's button sends this form off. */
export const FORM = "first-mate";
/** The ready-made mates to begin with. All of them are in New mate. */
const BEGIN = ["executive-assistant", "chief-of-staff", "personal-assistant"];

/** The first mate, on what is ready to run one. With nothing ready, first what puts that right. */
export function FirstMate({ state, onAble, onWays, onMaking, onMade }: { state: State; onAble: (able: boolean) => void; /** Nothing can run one yet. */ onWays: (is: boolean) => void; onMaking: (making: boolean) => void; onMade: () => void }) {
  const { templates, template, draft, set, startAt, own, onMade: keepFace, runs, ready, make } = useNewMate(state, BEGIN[0]), { link, account } = state.cloud;
  const runnable = !!runs && (runs.on !== "cloud" || (link === "ready" && !account?.blocked)), able = ready && runnable;
  useEffect(() => { onAble(able); }, [able, onAble]);
  useEffect(() => { onWays(!runnable); }, [runnable, onWays]);
  useEffect(() => startBlank, []); // New mate does not begin with this one, had it been left
  const send = async () => {
    if (!able) return;
    onMaking(true);
    try {
      const id = await make();
      if (!id) { onMaking(false); return; }
      write(id, (template?.starters ?? STARTERS)[0]);
      open({ mateId: id });
      onMade();
    } catch (e) { complain(e); onMaking(false); }
  };
  if (!runnable) return <Ways state={state} />;
  return (
    <form id={FORM} onSubmit={(e) => { e.preventDefault(); void send(); }} className="m-auto flex w-[460px] flex-col items-center">
      <FacePicker size={88} state={state} draft={draft} set={set} own={own} onMade={keepFace} />
      <input aria-label="Name" placeholder="Name" autoComplete="off" spellCheck={false} value={draft.name} maxLength={40} onChange={(e) => set({ ...draft, name: e.target.value })} className={cn(inputClass, "mt-3 h-8! w-52! rounded-lg! bg-background! dark:bg-white/7! px-2.5! text-center text-[13px]! font-medium")} />
      <div role="group" aria-label="Starting points" className="mt-3 flex w-full gap-1">
        {templates.filter((t) => BEGIN.includes(t.id)).map((t) => (
          <button key={t.id} type="button" aria-pressed={t === template} onClick={() => startAt(t)}
            className="h-7 min-w-0 flex-1 truncate rounded-lg px-2 text-[13px] font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-background dark:aria-pressed:bg-white/7 aria-pressed:text-foreground aria-pressed:shadow-xs">{t.name}</button>
        ))}
      </div>
      <textarea aria-label="Job" placeholder="Who it is and what it does" rows={12} value={draft.job} maxLength={4000} onChange={(e) => set({ ...draft, job: e.target.value })} className={cn(areaClass, "mt-1.5 rounded-lg! bg-background! dark:bg-white/7! px-3! py-2! text-[13px]! leading-5 [scrollbar-width:none]")} />
    </form>
  );
}

/** What a mate can run on, each with what makes it ready. */
function Ways({ state }: { state: State }) {
  const { known } = usePlans(state.agents), [paste, setPaste] = useState<Agent | null>(null), { waiting, start, cancel } = useSignIn(state), { link, account } = state.cloud;
  return (
    <div className="m-auto w-[440px]">
      <ul className="text-sm">
        {TOOLS.map((agent) => {
          const a = AGENTS[agent], status = known?.[agent], wrong = status && !status.ok ? trouble(status) : null;
          return (
            <Row key={agent} mark={<PlanMark agent={agent} size={20} />} name={a.name} below={paste === agent && wrong?.fix === "signIn" && <><span className="shrink-0 text-[13px] text-muted-foreground">Paste into Terminal</span><CopyLine text={a.signIn} /></>}>
              {!status ? <span className="shimmer">Checking</span> : !wrong ? "Ready" : wrong.fix === "signIn"
                ? <Button kind="quiet" title={wrong.words} aria-expanded={paste === agent} onClick={() => setPaste(paste === agent ? null : agent)}>Sign in</Button>
                : <Button kind="quiet" title={wrong.words} onClick={() => void attempt(window.api.openLink(wrong.fix === "install" ? a.install : a.help))}>{wrong.fix === "install" ? "Install" : "Help"}<ArrowUpRight size={13} /></Button>}
            </Row>
          );
        })}
        <Row mark={<ServerMark state={state} size={20} />} name={cloudName(state)}>
          {waiting ? <><span className="text-[13px]">Finish in your browser</span><Button kind="plain" onClick={cancel}>Cancel</Button></>
            : !isIn(state) ? <Button kind="quiet" onClick={start}>Sign in</Button>
            : link !== "ready" ? (link === "offline" ? "Offline" : <span className="shimmer">Connecting</span>)
            : !account?.blocked ? "Ready"
            : <><span title={account.blocked} className="min-w-0 truncate text-[13px]">{account.blocked}</span>{account.retry ? <Button kind="quiet" onClick={() => void window.api.makeOrganization?.().catch(complain)}>Try again</Button> : <BlockedButton account={account} server={state.cloud.server} />}</>}
        </Row>
      </ul>
    </div>
  );
}
const Row = ({ mark, name, below, children }: { mark: ReactNode; name: string; /** What to do, once asked for. */ below?: ReactNode; children: ReactNode }) => (
  <li>
    <div className="flex h-13 items-center gap-3">{mark}<span className="shrink-0 font-medium">{name}</span><span aria-live="polite" className="ml-auto flex min-w-0 items-center gap-1.5 text-muted-foreground">{children}</span></div>
    {below && <div className="appear mb-1.5 flex items-center gap-2 pl-8">{below}</div>}
  </li>
);
