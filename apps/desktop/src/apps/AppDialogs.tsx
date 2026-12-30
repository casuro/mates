// The dialog's layout is ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/bots/create. See THIRD_PARTY_NOTICES.md.
import { useState, type FormEvent, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { areaClass, Button, Dialog, inputClass, Keys } from "../kit";
import { cn, errorText } from "../lib";
import { HostField } from "../MateForm";
import { ModelField } from "../ModelPicker";
import { open, useAppState } from "../panes";
import { allows, appHostReady, keepRuns, modelsAt, useLastRuns } from "../RunsOn";
import { hush } from "../speech";
import type { AppRow, Host, Runs } from "../types";
import { AppSettings } from "./AppSettings";
import { askApp, useAppAsked } from "./ask";
import { openedApp } from "./data";

const done = () => askApp(null);

/** Once in the window: the dialogs askApp asks for. */
export function AppDialogs() {
  const asked = useAppAsked(), { apps } = useAppState();
  if (!asked || !apps) return null;
  if (asked.what === "new") return <Dialog title="New app" form onClose={done}><NewApp /></Dialog>;
  const app = apps.find((a) => a.id === asked.appId);
  if (!app) return null;
  if (asked.what === "settings") return <Dialog title={app.name} form="compact" onClose={done}><AppSettings app={app} /></Dialog>;
  if (asked.what === "rename") return <Dialog title="Rename" onClose={done}><Rename app={app} /></Dialog>;
  if (asked.what === "delete") return <Dialog title={`Delete ${app.name}?`} onClose={done}><Delete app={app} /></Dialog>;
  return <Dialog title="This update changes what the app keeps" form onClose={done}><NewData app={app} /></Dialog>;
}

/** Runs one thing at a time; a refusal is said in the dialog, which covers the rest of the window. */
function useWork() {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const work = async (what: () => Promise<unknown>) => { if (busy) return; setBusy(true); setError(""); try { await what(); } catch (e) { setError(errorText(e)); setBusy(false); } };
  return { busy, work, trouble: error && <p role="alert" data-selectable className="text-[12px] leading-4 [overflow-wrap:anywhere] text-destructive">{error}</p> };
}
function Form({ onSubmit, className, children }: { onSubmit: () => void; className?: string; children: ReactNode }) {
  return (
    <form className={className} onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}
      onKeyDown={(e) => { if (e.key === "Enter" && e.metaKey && !e.repeat) { e.preventDefault(); e.currentTarget.requestSubmit(); } }}>{children}</form>
  );
}

// The web app's suggestions (apps/web/src/components/apps/apps-home-parts.tsx).
const IDEAS = [
  { title: "Team lunch orders", prompt: "An app where our team adds their lunch order for Friday, and admins can see and clear the list." },
  { title: "Product waitlist", prompt: "A waitlist where people leave their name and email, and our team sees who signed up and marks who was invited." },
  { title: "Team directory", prompt: "A directory of our team: each person's name, role, team and location, searchable, with admins able to edit." },
];
/** What was begun, until it is made: closing the dialog loses nothing. */
let begun: { prompt: string; host: Host } = { prompt: "", host: "dynamic" };

function NewApp() {
  const state = useAppState(), [now, setNow] = useState(begun), { prompt } = now, host = appHostReady(state, now.host) ? now.host : "dynamic"; // signed out since it was picked
  const [picked, setPicked] = useState<Runs>(), of = modelsAt(host), last = useLastRuns(state, of), runs = picked && allows(of, picked.on) ? picked : last;
  const { busy, work, trouble } = useWork(), ready = prompt.trim() !== "" && !!runs && !busy;
  const put = (next: Partial<typeof begun>) => { begun = { ...begun, ...next }; setNow(begun); }, keep = (text: string) => put({ prompt: text });
  const make = () => { if (ready) void work(async () => { const appId = await window.api.apps.create({ prompt: prompt.trim(), host, runs }); begun = { ...begun, prompt: "" }; done(); open({ appId }); }); };
  return (
    <Form onSubmit={make} className="flex min-h-0 flex-col gap-4">
      <div className="flex min-h-0 flex-col gap-3 pt-1">
        <div role="group" aria-label="Ideas" className="flex shrink-0 flex-wrap gap-1.5">
          {IDEAS.map((i) => (
            <button key={i.title} type="button" aria-pressed={i.prompt === prompt} onClick={() => keep(i.prompt === prompt ? "" : i.prompt)}
              className="inline-flex h-[26px] shrink-0 items-center rounded-[13px] border border-input px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-tint/6 hover:text-foreground aria-pressed:border-transparent aria-pressed:bg-tint/14 aria-pressed:text-foreground">{i.title}</button>
          ))}
        </div>
        <textarea data-focus aria-label="What the app is for and who uses it" placeholder="An app where ..." rows={5} value={prompt} maxLength={8000} onChange={(e) => keep(e.target.value)} className={cn(areaClass, "field-sizing-content max-h-[240px] min-h-[118px] px-3! py-2! leading-5")} />
        {trouble}
      </div>
      <div className="@container grid shrink-0 grid-cols-2 gap-x-2 gap-y-1.5">
        <span className="text-xs text-muted-foreground">Host</span><span className="text-xs text-muted-foreground">Model</span>
        <HostField ready={appHostReady} value={host} state={state} onChange={(to) => { put({ host: to }); setPicked(runs); }} />
        <ModelField value={runs} host={of} state={state} onChange={(to) => { setPicked(to); keepRuns(to); }} />
      </div>
      <div className="flex shrink-0 justify-end"><Button type="submit" disabled={!ready} className="h-8 px-3">Create<Keys /></Button></div>
    </Form>
  );
}

function Rename({ app }: { app: AppRow }) {
  const [name, setName] = useState(app.name), { busy, work, trouble } = useWork(), words = name.trim();
  return (
    <Form className="space-y-3" onSubmit={() => { if (words === app.name) done(); else if (words) void work(async () => { await window.api.apps.rename(app.id, words); done(); }); }}>
      <input data-focus aria-label="Name" value={name} maxLength={60} autoComplete="off" spellCheck={false} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} className={inputClass} />
      {trouble}
      <div className="flex justify-end gap-1"><Button kind="plain" onClick={done}>Cancel</Button><Button type="submit" disabled={!words || busy}>Save</Button></div>
    </Form>
  );
}

/** Its data goes with it and nothing brings it back, so its name is typed, as on the web. */
function Delete({ app }: { app: AppRow }) {
  const [typed, setTyped] = useState(""), { busy, work, trouble } = useWork(), sure = typed.trim() === app.name.trim();
  return (
    <Form className="space-y-3" onSubmit={() => { if (sure) void work(async () => { hush(); await window.api.apps.remove(app.id); done(); }); }}>
      <p>Its address, database and files go, for good.</p>
      <input data-focus aria-label={`Type ${app.name} to confirm`} placeholder={`Type ${app.name} to confirm`} value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} className={inputClass} />
      {trouble}
      <div className="flex justify-end gap-1"><Button kind="plain" onClick={done}>Cancel</Button><Button type="submit" kind="danger" disabled={!sure || busy}>Delete</Button></div>
    </Form>
  );
}

const plugins = [remarkGfm];
function NewData({ app }: { app: AppRow }) {
  // What is agreed to is what is read here: one that changes meanwhile is asked about again by the server.
  const [text] = useState(() => openedApp(app.id)?.newData ?? ""), { busy, work, trouble } = useWork();
  return (
    <Form className="flex min-h-0 flex-col gap-4" onSubmit={() => void work(async () => { await window.api.apps.publish(app.id, { newData: true }); done(); })}>
      <div data-selectable tabIndex={0} className="prose min-h-0 overflow-y-auto rounded-md border border-input px-3 py-2 text-[13px]! leading-5!"><Markdown remarkPlugins={plugins} components={{ a: ({ children }) => <>{children}</>, img: () => null }}>{text}</Markdown></div>
      {trouble}
      <div className="flex shrink-0 justify-end gap-1"><Button kind="plain" onClick={done}>Cancel</Button><Button type="submit" disabled={busy} data-focus>Update</Button></div>
    </Form>
  );
}
