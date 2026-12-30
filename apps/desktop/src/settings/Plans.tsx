import { useState, type ReactNode } from "react";
import { ServerMark, useSignIn } from "../Account";
import { cloudName, isEnded } from "../cloud";
import { ArrowUpRight, CircleCheck } from "../icons";
import { Button, PlanMark } from "../kit";
import { AGENTS, ago, attempt, useNow } from "../lib";
import { useAppState } from "../panes";
import { CheckAgain, CopyLine, trouble, usePlans } from "../Plan";
import type { Agent, AgentStatus, PlanUsage, State } from "../types";
import { percent, until, useUsage } from "../Usage";
import { credits } from "./cloud";
import { Loading, Meter, Page, Row, Section, Value } from "./kit";

const ALL: Agent[] = ["claude", "codex"];
const quiet = "font-normal whitespace-normal text-muted-foreground";
const Ready = () => <span className="flex items-center gap-1 text-muted-foreground"><CircleCheck size={14} className="text-(--going)" />Ready</span>;

/** Every plan the person's mates run on, and how much of each is used. */
export default function Plans() {
  const state = useAppState(), { known, checking, check } = usePlans(state.agents), { plans, refresh } = useUsage(state), [busy, setBusy] = useState(false);
  const again = async () => { setBusy(true); await Promise.all([check(), refresh()]); setBusy(false); };
  return (
    <Page title="Plans" action={<CheckAgain checking={checking || busy} onCheck={() => void again()} />}>
      {ALL.map((a) => <Own key={a} agent={a} status={known?.[a] ?? null} usage={plans.find((u) => u.id === a)} />)}
      <Cloud state={state} usage={plans.find((u) => u.id === "cloud")} />
    </Page>
  );
}

/** A plan of the person's own, through its program on this Mac. */
function Own({ agent, status, usage }: { agent: Agent; status: AgentStatus | null; usage?: PlanUsage }) {
  const a = AGENTS[agent], wrong = status && !status.ok ? trouble(status) : null, mark = <PlanMark agent={agent} size={16} />;
  return (
    <Section title={a.name}>
      {!status ? <Loading rows={2} /> : wrong ? (
        <Row icon={mark} label={wrong.words} below={wrong.fix === "signIn" && <div className="mt-1 mb-1 flex items-center gap-2"><span className="shrink-0 text-xs text-muted-foreground">Paste into Terminal</span><CopyLine text={a.signIn} /></div>}>
          {wrong.fix !== "signIn" && <Button kind="quiet" small onClick={() => void attempt(window.api.openLink(wrong.fix === "install" ? a.install : a.help))}>{wrong.fix === "install" ? `Get ${a.program}` : "Help"}<ArrowUpRight size={13} /></Button>}
        </Row>
      ) : <Used icon={mark} name={a.name} usage={usage}><Ready /></Used>}
    </Section>
  );
}

function Cloud({ state, usage }: { state: State; usage?: PlanUsage }) {
  const { link, account } = state.cloud, ended = isEnded(state), { waiting, start, cancel } = useSignIn(state), mark = <ServerMark state={state} size={16} />;
  return (
    <Section title={cloudName(state)}>
      {account ? <Used icon={mark} name={cloudName(state)} usage={usage}>{link === "ready" ? <Ready /> : ended && !waiting ? <Button kind="quiet" small onClick={start}>Sign in</Button> : ended ? <><Value>Finish in your browser</Value><Button kind="plain" small onClick={cancel}>Cancel</Button></> : <Value>{link === "offline" ? "Offline" : "Connecting"}</Value>}</Used> : (
        <Row icon={mark} label={waiting ? "Finish in your browser" : "Not signed in"}>
          {waiting ? <Button kind="plain" small onClick={cancel}>Cancel</Button> : <Button kind="quiet" small onClick={start}>Sign in</Button>}
        </Row>
      )}
    </Section>
  );
}

/** A plan that is ready: its name, what is used of each of its limits, and why that could not be read. */
function Used({ icon, name, usage, children }: { icon: ReactNode; name: string; usage?: PlanUsage; children: ReactNode }) {
  const now = useNow(60_000), old = usage?.at && usage.windows.length && now - usage.at > 30 * 60_000 ? ago(usage.at, now) : null;
  return <>
    <Row icon={icon} label={usage?.plan ? `${name} ${usage.plan}` : name}>{children}</Row>
    {usage?.windows.map((w) => (
      <Row key={w.label} label={w.label} value={w.resetsAt ? `Resets ${w.resetsAt - now < 60_000 ? "now" : `in ${until(w.resetsAt, now)}`}` : undefined}>
        <Meter used={w.used} className="w-[120px]" /><Value className="w-9 text-right text-foreground!">{percent(w.used)}%</Value>
      </Row>
    ))}
    {usage?.credits && <Row label="Credits left"><Value>{credits(usage.credits.left)}{usage.credits.of ? ` of ${credits(usage.credits.of)}` : ""}</Value></Row>}
    {usage?.error && <Row label={<span className={quiet}>{usage.error}</span>} />}
    {old && <Row label={<span className={quiet}>Read {old}{/^\d+[mh]$/.test(old) ? " ago" : ""}</span>} />}
  </>;
}
