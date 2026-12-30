import { useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { hostName } from "../cloud";
import { ArrowUpRight, Check, Copy, Loader } from "../icons";
import { Button, Confirm, Dialog, IconButton, inputClass } from "../kit";
import { attempt, complain, errorText } from "../lib";
import { NAMES } from "../outside";
import { useAppState } from "../panes";
import type { AgentsSettings, OutsideKind, SettingsApi } from "../types";
import { Wrong } from "./parts";

// Connecting an agent outside Casuro: the steps a person does in its app, as the web app has them (apps/web/src/lib/outside-connect.ts).
// The code is held by the open window alone, and goes with it.

/** An agent Casuro has. `code`: told once, null for Dots, which signs in instead. `seenBefore`: when it last called with an earlier code. */
type Given = { id: string; code: string | null; seenBefore?: number | null };
/** An agent that was set up before: with a new code, or its steps once more. */
export type Again = Given & { kind: OutsideKind };

const HERE = /^https?:\/\/(localhost|[^/:]+\.localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i;
/** What the agent is told, with the name the connector gets there: Casuro, or the server's of the person's own. */
const first = (name: string) => `Use the ${name} connector: call read_task and tell me what it says.`;
const routine = (name: string) => `Make a routine with a webhook trigger. Its instruction: "When you are woken, use the ${name} connector: call read_task, then claim_task, do the work, then finish_task." I will add the ${name} connector next.`;
const connector = (name: string, url: string) => `Create a custom connector named ${name}. It is a remote MCP server at ${url}, over streamable HTTP. It needs a key, sent as an Authorization: Bearer header. Ask me for the key in your secure prompt, not in this chat. Then list its tools and save the connector so you can use it later. The tools are read_task, claim_task and finish_task.`;
const newKey = (name: string) => `Replace the key of my connector named ${name}. Ask me for the new key in your secure prompt, not in this chat.`;
const schedule = (name: string) => `Every hour, check ${name} for tasks, using the connector named ${name}.

1. Call read_task without an id. It gives the oldest task waiting.
2. If no task is waiting, do nothing and do not message me.
3. Call claim_task for that task. If it cannot be claimed, stop until the next check.
4. Do the work the task asks for.
5. Call finish_task with the result. If you could not do it, call finish_task and say why.
6. Go back to step 1 and take the next one, one after another, until none is waiting.`;
const watch = (name: string) => `Watch ${name} for the task.waiting event. Each time one arrives, call read_task with its task_id, then claim_task, do the work, and call finish_task once with the result.`;

export function CopyButton({ what, text }: { what: string; text: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1500); return () => clearTimeout(t); }, [done]);
  return <IconButton label={done ? "Copied" : `Copy ${what}`} disabled={!text} onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true), complain)}>{done ? <Check size={14} /> : <Copy size={14} />}</IconButton>;
}
const Message = ({ children }: { children: string }) => <div className="flex items-start gap-2 rounded-md bg-tint/6 py-1 pr-1 pl-2.5"><p data-selectable className="line-clamp-2 min-w-0 flex-1 py-0.5 leading-5">{children}</p><CopyButton what="message" text={children} /></div>;
/** What to fill in there: a value to paste has a copy button, one to pick has none. */
const Fill = ({ rows }: { rows: [name: string, value: string, pick?: "pick"][] }) => (
  <div className="rounded-md bg-tint/6 py-0.5 pr-1 pl-2.5">{rows.map(([name, value, pick]) => (
    <div key={name} className="flex h-7 items-center gap-2">
      <span className={`shrink-0 text-muted-foreground ${rows.length > 1 ? "w-[96px]" : ""}`}>{name}</span><span data-selectable className="min-w-0 flex-1 truncate">{value}</span>{!pick && <CopyButton what={name} text={value} />}
    </div>
  ))}</div>
);
const B = ({ children }: { children: ReactNode }) => <b className="font-semibold">{children}</b>;
const Field = ({ label, ...more }: { label: string } & InputHTMLAttributes<HTMLInputElement>) => <label className="flex items-center gap-2"><span className="w-[60px] shrink-0 text-muted-foreground">{label}</span><input className={inputClass} spellCheck={false} autoComplete="off" {...more} /></label>;

type Step = { text: ReactNode; more?: ReactNode; /** Behind the person: ticked, not numbered. */ done?: boolean };
export function Steps({ steps, from = 1 }: { steps: Step[]; /** The first one's number. */ from?: number }) {
  return (
    <ol className="min-h-0 flex-1 space-y-4 overflow-y-auto">{steps.map(({ text, more, done }, i) => (
      <li key={i} className="flex gap-2.5">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-tint/10 text-[11px] font-medium tabular-nums">{done ? <><Check size={12} /><span className="sr-only">Done</span></> : from + i}</span>
        <div className="min-w-0 flex-1 space-y-2"><p className="leading-5">{text}</p>{more}</div>
      </li>
    ))}</ol>
  );
}

/** What makes the agent call Casuro. `code` is empty until there is one. */
function stepsOf(name: string, kind: OutsideKind, { url, dotsUrl }: AgentsSettings, code: string, again: boolean): Step[] {
  const tryIt = { text: "Send it this message", more: <Message>{first(name)}</Message> };
  if (kind === "grok_bot") return [
    ...(again ? [{ text: <>In Grok Bot, remove the old <B>{name}</B> connector</> }] : []),
    { text: <>In Grok Bot, open <B>Connect apps</B>, then <B>Add a custom connector</B></> },
    { text: <>Fill it in, then choose <B>Add plugin</B></>, more: <Fill rows={[["Name", name], ["Type", "Remote HTTPS", "pick"], ["Server URL", url], ["Header key", "Authorization"], ["Header value", code && `Bearer ${code}`], ["Run it on", "Grok Bot's computer", "pick"]]} /> },
    tryIt,
  ];
  if (kind === "muse") {
    const allow = <>If it asks to use {name}, choose <B>Always allow</B></>;
    return [
      { text: "Send Muse this message", more: <Message>{again ? newKey(name) : connector(name, url)}</Message> },
      { text: "Paste the key into its secure prompt, not the chat", more: <Fill rows={[["Key", code]]} /> },
      ...(again ? [] : [{ text: <>Send this one, for its schedule. {allow}</>, more: <Message>{schedule(name)}</Message> }]),
      { text: again ? <>Send this one, to try it. {allow}</> : "Send this one, to try it", more: <Message>{first(name)}</Message> },
    ];
  }
  return [
    { text: <>In ChatGPT's plugins, press <B>+</B>, then <B>Add custom MCP server</B></>, more: <Button kind="quiet" small onClick={() => void attempt(window.api.openLink("https://chatgpt.com/plugins"))}>Open ChatGPT<ArrowUpRight size={12} /></Button> },
    { text: "Fill it in and create it", more: <Fill rows={[["Name", name], ["Server URL", dotsUrl], ["Authentication", "OAuth", "pick"], ["OIDC enabled", "Off, in the advanced settings", "pick"]]} /> },
    { text: `Install it and sign in to ${name}` },
    { text: "Send your dot this message", more: <Message>{watch(name)}</Message> },
  ];
}

export function ConnectAgent({ kind, now, api, again, onClose }: { kind: OutsideKind; /** The page as it is, which says when the agent has called. */ now: AgentsSettings; api: SettingsApi; again?: Given; onClose: () => void }) {
  const [given, setGiven] = useState<Given | null>(again ?? null), [hook, setHook] = useState({ url: "", key: "" }), [busy, setBusy] = useState(false), [wrong, setWrong] = useState(""), [leaving, setLeaving] = useState(false);
  const gone = useRef(false), begun = useRef(false), agent = now.agents.find((a) => a.id === given?.id), name = agent?.name ?? NAMES[kind];
  const ours = hostName(useAppState()), far = HERE.test(kind === "dots" ? now.dotsUrl : now.url), begins = kind === "grok_bot" && !given;
  const connected = !!agent && (kind === "dots" ? agent.watching : (agent.seenAt ?? 0) > (given!.seenBefore ?? 0)), signedIn = kind === "dots" && !!agent?.seenAt;

  const connect = async () => {
    setBusy(true); setWrong("");
    try {
      const made = await api.connectAgent({ kind, ...(kind === "grok_bot" ? { webhookUrl: hook.url, webhookKey: hook.key } : {}) });
      if (gone.current) { await attempt(api.removeAgent(made.id)); return; } // the window was closed meanwhile
      setGiven(made);
    } catch (e) { if (!gone.current) setWrong(errorText(e)); }
    setBusy(false);
  };
  useEffect(() => {
    gone.current = false;
    // Only Grok Bot is asked for something before Casuro can have it.
    if (!begun.current && !again && kind !== "grok_bot" && !far) { begun.current = true; void connect(); }
    return () => { gone.current = true; };
  }, []);

  /** Asked first where something would be lost: an agent that is not connected yet, or a code that is not shown again. */
  const close = () => { if (given && !connected && (!again || given.code)) setLeaving(true); else onClose(); };
  const waits = kind !== "dots" ? `Waiting for ${NAMES[kind]}` : signedIn ? "Signed in, not watching yet" : "Waiting for ChatGPT to sign in";
  return (
    <Dialog form title={again?.code ? `New code for ${name}` : `Connect ${name}`} onClose={close}>
      {far && !again ? <>
        <p role="alert">{NAMES[kind]} cannot reach this server: its address is on this computer.</p>
        <div className="mt-5 flex shrink-0 justify-end"><Button kind="quiet" onClick={onClose}>Close</Button></div>
      </> : begins ? (
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={(e) => { e.preventDefault(); if (hook.url.trim() && hook.key.trim() && !busy) void connect(); }}>
          <Steps steps={[
            { text: "Send Grok Bot this message", more: <Message>{routine(ours)}</Message> },
            { text: <>Click your bot's name, <B>Details</B>, then the new routine. Copy both from <B>Webhook</B></>, more: (
              <div className="space-y-1.5">
                <Field label="POST to" placeholder="https://" value={hook.url} onChange={(e) => setHook({ ...hook, url: e.target.value })} />
                <Field label="Key" type="password" autoComplete="new-password" value={hook.key} onChange={(e) => setHook({ ...hook, key: e.target.value })} />
              </div>
            ) },
          ]} />
          {wrong && <Wrong>{wrong}</Wrong>}
          <div className="mt-5 flex shrink-0 justify-end gap-1"><Button kind="plain" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!hook.url.trim() || !hook.key.trim() || busy}>Next</Button></div>
        </form>
      ) : <>
        <Steps key="after" steps={stepsOf(ours, kind, now, given?.code ?? "", !!again?.code)} from={kind === "grok_bot" && !again ? 3 : 1} />
        {wrong && <Wrong>{wrong}</Wrong>}
        <div className="mt-5 flex shrink-0 items-center justify-end gap-1">
          {!wrong && <span role="status" className={`mr-auto flex items-center gap-1.5 ${connected ? "font-medium" : "text-muted-foreground"}`}>{connected ? <Check size={14} className="text-(--going)" /> : <Loader size={14} className="motion-safe:animate-spin" />}{connected ? "Connected" : waits}</span>}
          {wrong && <Button disabled={busy} onClick={() => void connect()}>Try again</Button>}
          <Button kind={connected ? "main" : "quiet"} onClick={close}>{connected ? "Done" : "Close"}</Button>
        </div>
      </>}
      {leaving && !connected && (again
        ? <Confirm title="Close without the new code?" yes="Close" onClose={() => setLeaving(false)} onYes={onClose}><p>It is not shown again.</p></Confirm>
        : <Confirm title={`Stop connecting ${name}?`} yes="Stop" onClose={() => setLeaving(false)} onYes={async () => { if (await attempt(api.removeAgent(given!.id))) onClose(); }}><p>It is removed from {ours}.</p></Confirm>)}
    </Dialog>
  );
}
