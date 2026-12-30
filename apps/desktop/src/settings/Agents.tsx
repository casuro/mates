import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Loader } from "../icons";
import { Button, Confirm, Dialog, IconButton } from "../kit";
import { attempt, useNow } from "../lib";
import { AgentMark, kindsAt, NAMES } from "../outside";
import { openSettings, useAppState, useSettings } from "../panes";
import { usePlans } from "../Plan";
import type { AgentsSettings, SettingsApi } from "../types";
import { MUSE_USAGE, percent, until, useGrokUsage } from "../Usage";
import { CloudPage, date } from "./cloud";
import { ConnectAgent, CopyButton, Steps, type Again } from "./ConnectAgent";
import { KeptSwitch, Meter, Row, Section, Value } from "./kit";
import { RowMenu } from "./parts";

type Agent = AgentsSettings["agents"][number];
type Grok = ReturnType<typeof useGrokUsage>;

const words = new Intl.RelativeTimeFormat("en");
function seen(a: Agent, now: number) {
  if (a.kind === "dots" && !a.watching) return a.seenAt ? "Signed in, not watching yet" : "Waiting for ChatGPT to sign in";
  if (!a.seenAt) return "Not connected yet";
  const m = Math.floor((now - a.seenAt) / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return `Last seen ${m < 1 ? "just now" : h < 1 ? words.format(-m, "minute") : d < 1 ? words.format(-h, "hour") : d < 7 ? words.format(-d, "day") : date(a.seenAt)}`;
}

/** As wide as the menu of the row above, so that everything ends at the same line. */
const Gap = () => <span className="w-6 shrink-0" />;
const under = (label: string) => <span className="pl-9 font-normal">{label}</span>;

function Used({ agent, grok, now, onSetUp }: { agent: Agent; grok: Grok; now: number; onSetUp: () => void }) {
  if (agent.kind === "grok_bot" && grok) return (
    <Row label={under("Usage")}>
      {grok.setup ? <><span className="mr-1.5 text-muted-foreground">{{ install: "Install", signIn: "Sign in to", update: "Update" }[grok.setup]} Grok to see how much is used</span><Button kind="quiet" small onClick={onSetUp}>Set up</Button></>
        : grok.used === undefined ? <>{grok.reading ? <Loader size={14} className="motion-safe:animate-spin text-muted-foreground" /> : <Value>{grok.error ?? "No reading yet"}</Value>}<Gap /></>
        : <>{grok.resetsAt && <Value>Resets {grok.resetsAt - now < 60_000 ? "now" : `in ${until(grok.resetsAt, now)}`}</Value>}<Meter used={grok.used} className="mx-1.5 w-[120px]" /><Value className="text-foreground!">{percent(grok.used)}%</Value><Gap /></>}
    </Row>
  );
  if (agent.kind === "grok_bot" || agent.tasks === null) return null;
  return <Row label={under("Usage")}><Value>{agent.tasks} {agent.tasks === 1 ? "task" : "tasks"} this week</Value>{agent.kind === "muse" ? <IconButton label="Open Muse's usage" onClick={() => void attempt(window.api.openLink(MUSE_USAGE))}><ArrowUpRight size={15} /></IconButton> : <Gap />}</Row>;
}

const Command = ({ children }: { children: string }) => <div className="flex h-8 items-center gap-2 rounded-md bg-tint/6 pr-1 pl-2.5"><code data-selectable className="min-w-0 flex-1 truncate font-mono text-[11px]">{children}</code><CopyButton what="command" text={children} /></div>;
/** How long after one look for Grok the next begins. */
const LOOK = 5000;
function SetUpGrok({ grok, onClose }: { grok: Grok; onClose: () => void }) {
  const { check } = usePlans(useAppState().agents), began = useRef(grok?.setup), used = grok?.setup ? undefined : grok?.used, ready = used !== undefined, here = !!grok && grok.setup !== "install" && grok.setup !== "update";
  useEffect(() => {
    if (ready) return;
    let timer = 0, off = false;
    const look = async () => { await check(); if (!off) timer = window.setTimeout(look, LOOK); };
    timer = window.setTimeout(look, LOOK);
    return () => { off = true; clearTimeout(timer); };
  }, [ready, check]);
  return (
    <Dialog form title="Set up Grok usage" onClose={onClose}>
      <Steps steps={[
        { text: `${began.current === "update" ? "Update" : "Install"} Grok: paste this into Terminal`, more: <Command>curl -fsSL https://x.ai/cli/unified/install.sh | bash</Command>, done: here },
        { text: "Sign in with the account Grok Bot uses", more: <Command>grok login</Command>, done: here && grok.setup !== "signIn" },
      ]} />
      <div className="mt-5 flex h-7 shrink-0 items-center justify-between">
        {ready ? <span role="status" className="flex items-center gap-2"><AgentMark kind="grok_bot" size={20} />{percent(used)}% used<Meter used={used} className="w-[120px]" /></span>
          : <span role="status" className="flex min-w-0 items-center gap-1.5 text-muted-foreground"><Loader size={14} className="shrink-0 motion-safe:animate-spin" /><span className="truncate">{!grok?.setup && grok?.error || "Waiting for Grok"}</span></span>}
        <Button kind={ready ? "main" : "quiet"} onClick={onClose}>{ready ? "Done" : "Close"}</Button>
      </div>
    </Dialog>
  );
}

function List({ all, api }: { all: AgentsSettings; api: SettingsApi }) {
  const state = useAppState(), grok = useGrokUsage(state), { connect } = useSettings(), now = useNow(30_000), { agents } = all;
  const [settingUp, setSettingUp] = useState(false), [again, setAgain] = useState<Again | null>(null), [asking, setAsking] = useState<{ agent: Agent; what: "code" | "remove" } | null>(null);
  return <>
    <Section>
      {agents.map((a) => [
        <Row key={a.id} icon={<AgentMark kind={a.kind} />} label={a.name} value={seen(a, now)}>
          <KeptSwitch label={a.name} on={a.on} onSave={(on) => api.setAgent(a.id, { on })} />
          <RowMenu label={`More for ${a.name}`} items={[
            // Off, no code of its works, so a new one could not be tried.
            a.kind === "dots" ? { label: "Setup steps", disabled: !a.on, onPick: () => setAgain({ kind: a.kind, id: a.id, code: null }) } : { label: "New code", disabled: !a.on, onPick: () => setAsking({ agent: a, what: "code" }) },
            "line", { label: "Remove", danger: true, onPick: () => setAsking({ agent: a, what: "remove" }) },
          ]} />
        </Row>,
        <Used key={`${a.id}/used`} agent={a} grok={grok} now={now} onSetUp={() => setSettingUp(true)} />,
        <Row key={`${a.id}/asks`} label={under("Ask before sending")}><KeptSwitch label={`Ask before sending to ${a.name}`} on={a.asks} onSave={(asks) => api.setAgent(a.id, { asks })} /><Gap /></Row>,
      ])}
      {kindsAt(state).filter((k) => !agents.some((a) => a.kind === k)).map((k) => <Row key={k} icon={<AgentMark kind={k} />} label={NAMES[k]}><Button kind="quiet" small onClick={() => openSettings("outside-agents", k)}>Connect</Button></Row>)}
    </Section>
    {settingUp && <SetUpGrok grok={grok} onClose={() => setSettingUp(false)} />}
    {connect && <ConnectAgent key={connect} kind={connect} now={all} api={api} onClose={() => openSettings("outside-agents")} />}
    {again && <ConnectAgent key={again.id} kind={again.kind} now={all} api={api} again={again} onClose={() => setAgain(null)} />}
    {asking?.what === "code" && <Confirm title={`New code for ${asking.agent.name}?`} yes="Make new code" onClose={() => setAsking(null)} onYes={async () => {
      const { id, kind } = asking.agent;
      await attempt(api.newAgentCode(id).then((made) => setAgain({ id, kind, ...made })));
      setAsking(null);
    }}><p>The old code stops working right away.</p></Confirm>}
    {asking?.what === "remove" && <Confirm title={`Remove ${asking.agent.name}?`} yes="Remove" onClose={() => setAsking(null)} onYes={async () => { await attempt(api.removeAgent(asking.agent.id)); setAsking(null); }}><p>Its tasks are deleted too. This cannot be undone.</p></Confirm>}
  </>;
}

export default function Agents() {
  return <CloudPage id="outside-agents">{(all, api) => <List all={all} api={api} />}</CloudPage>;
}
