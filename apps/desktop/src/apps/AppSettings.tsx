import { useEffect, useRef, useState, type ComponentProps, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { HostField } from "../MateForm";
import { ArrowUpRight, Plus, X } from "../icons";
import { Button, IconButton, inputClass, Menu } from "../kit";
import { attempt, clock, cn, errorText, isToday, useNow, when } from "../lib";
import { SignInHere } from "../panels/ended";
import { useAppState } from "../panes";
import { appHostReady, isIn } from "../RunsOn";
import { Loading, Row as Line, Select, Tag, TextField, Trouble, Value } from "../settings/kit";
import type { AppRole, AppRow, AppSecret, AppSettings as Shown, GithubAccount } from "../types";
import { askApp } from "./ask";

const TABS = ["Settings", "Versions", "GitHub", "Secrets", "Access"] as const;
type Tab = (typeof TABS)[number];
/** Only Casuro has these. */
const ACCOUNT: Tab[] = ["GitHub", "Secrets", "Access"];
type Props = { app: AppRow; now: Shown };

/** What it shows, followed while it is open. */
function useAppSettings(id: string) {
  const [now, setNow] = useState<Shown | null>(null), [error, setError] = useState(""), [turn, setTurn] = useState(0), inside = isIn(useAppState());
  useEffect(() => {
    const { appSettings } = window.api;
    let gone = false, heard = false;
    const take = (to: Shown) => { setNow(to); setError(""); };
    const off = appSettings.onChange((of, value) => { if (of !== id) return; heard = true; if ("error" in value) setError(value.error); else take(value); });
    appSettings.open(id).then((value) => { if (!gone && !heard) take(value); }, (e) => { if (!gone) setError(errorText(e)); });
    return () => { gone = true; off(); void appSettings.close(id).catch(() => {}); };
  }, [id, turn, inside]);
  return { now, error, again: () => { setError(""); setTurn((n) => n + 1); } };
}

/** The web app's underlined tabs, in a window of one size. */
export function AppSettings({ app }: { app: AppRow }) {
  const [at, go] = useState<Tab>("Settings"), { now, error, again } = useAppSettings(app.id), inside = isIn(useAppState());
  const tabs = TABS.filter((t) => t !== "GitHub" || !inside || !now || now.github), On = { Settings: General, Versions, GitHub, Secrets, Access }[at];
  const along = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (tabs.indexOf(at) + step + tabs.length) % tabs.length;
    go(tabs[next]); (e.currentTarget.children[next] as HTMLElement).focus();
  };
  return (
    <div className="flex h-[304px] flex-col">
      <div role="tablist" aria-label={app.name} onKeyDown={along} className="-mx-5 -mt-1.5 flex shrink-0 gap-5 border-b border-border px-5">
        {tabs.map((t) => <button key={t} type="button" role="tab" aria-selected={t === at} tabIndex={t === at ? 0 : -1} data-focus={t === at || undefined} onClick={() => go(t)} className={cn("plain-focus -mb-px h-8 border-b-[1.5px] text-[13px] transition-colors hover:text-foreground focus-visible:text-foreground", t === at ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground")}>{t}</button>)}
      </div>
      <div key={at} role="tabpanel" aria-label={at} className="-mx-5 -mb-5 flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pt-2 pb-4">
        {!inside && ACCOUNT.includes(at) ? <SignInHere className="flex-1" /> : error ? <Trouble words={error} onRetry={again} /> : now ? <On app={app} now={now} /> : <Loading rows={5} />}
      </div>
    </div>
  );
}

const List = ({ children }: { children: ReactNode }) => <div className="divide-y divide-border [&>ul]:divide-y [&>ul]:divide-border">{children}</div>;
const Row = (p: ComponentProps<typeof Line>) => <Line {...p} className="py-1" />;
/** One thing at a time; what went wrong is said by the window. */
function useBusy() {
  const [busy, setBusy] = useState(false);
  return { busy, run: async (what: Promise<unknown>) => { setBusy(true); const done = await attempt(what); setBusy(false); return done; } };
}

function General({ app, now }: Props) {
  const state = useAppState(), { busy, run } = useBusy(), { apps, appSettings } = window.api, { who, running } = now;
  return (
    <List>
      <Row label="Name"><TextField label="Name" value={app.name} needed maxLength={60} onSave={(name) => apps.rename(app.id, name)} /></Row>
      <Row label="Address"><Value>{now.address ?? "Not published"}</Value></Row>
      <Row label="Host"><span className="w-[220px] [&_button]:h-7"><HostField ready={appHostReady} value={app.host} state={state} onChange={(to) => void run(apps.setHost(app.id, to))} /></span></Row>
      {isIn(state) && (
        <Row label="Who can open it" below={(who.note || who.reasons.length > 0) && <div data-selectable className="space-y-0.5 pb-1 text-xs leading-[17px] text-muted-foreground">{[who.note, ...who.reasons].map((words) => words && <p key={words}>{words}</p>)}</div>}>
          <Select label="Who can open it" value={who.is} disabled={who.is === "private" && !who.canBePublic} options={[{ id: "private", label: "Private" }, { id: "public", label: "Public" }]} onSave={(to) => appSettings.setWho(app.id, to)} />
        </Row>
      )}
      {isIn(state) && running !== "draft" && <Row label="Running"><Button kind="quiet" disabled={busy} onClick={() => void run(running === "live" ? apps.pause(app.id) : apps.resume(app.id))}>{running === "live" ? "Pause" : "Resume"}</Button></Row>}
      <Row label="Delete this app"><Button kind="quiet" className="text-destructive!" onClick={() => askApp({ what: "delete", appId: app.id })}>Delete</Button></Row>
    </List>
  );
}

function Versions({ app, now }: Props) {
  const [asked, setAsked] = useState<string | null>(null), { busy, run } = useBusy(), { appSettings } = window.api;
  if (!now.versions.length) return <p className="flex flex-1 items-center justify-center text-muted-foreground">No versions yet</p>;
  return (
    <List>
      <ul>{now.versions.map((v) => (
        <Row key={v.commit} as="li" label={<span title={v.title}>{v.title}</span>}>
          {asked === v.commit ? <>
            <Value className="mr-1 text-xs">Keeps its data</Value><Button kind="plain" small onClick={() => setAsked(null)}>Cancel</Button>
            <Button small disabled={busy} onClick={() => void run(appSettings.restore(app.id, v.commit)).then((done) => { if (done) setAsked(null); })}>Restore</Button>
          </> : <>
            <Value className="text-xs">{moment(v.at)}</Value>
            {v.number !== null && <Tag tone={v.live ? "good" : "quiet"}>{v.live ? `v${v.number} Active` : `v${v.number}`}</Tag>}
            {v.canRestore && <Button kind="quiet" small aria-label={`Restore ${v.title}`} disabled={busy} onClick={() => setAsked(v.commit)}>Restore</Button>}
          </>}
        </Row>
      ))}</ul>
      {now.moreVersions && <div className="flex justify-center pt-2"><Button kind="plain" small disabled={busy} onClick={() => void run(appSettings.olderVersions(app.id))}>Show more</Button></div>}
    </List>
  );
}

const GitHubMark = ({ size }: { size: number }) => <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden className="shrink-0"><path fillRule="evenodd" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" /></svg>;
const span = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
/** "3 minutes ago", as the web says it. */
function since(at: number, now: number) {
  const m = Math.max(0, Math.round((now - at) / 60_000));
  return m < 1 ? "just now" : m < 60 ? span.format(-m, "minute") : m < 24 * 60 ? span.format(-Math.round(m / 60), "hour") : span.format(-Math.round(m / 1440), "day");
}
/** Without the weekday: a version's title needs the room. */
const moment = (at: number) => { const words = when(at); return /^(Today|Yesterday)/.test(words) ? words : `${short(at)} ${clock(at)}`; };
const short = (at: number) => (isToday(at) ? clock(at) : when(at).startsWith("Yesterday") ? "Yesterday" : new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
const openLink = (url: string) => void attempt(window.api.openLink(url));

function GitHub({ app, now: { github } }: Props) {
  const { busy, run } = useBusy(), minute = useNow(30_000), { appSettings } = window.api;
  if (!github) return null;
  const { repo, step, accounts, changes } = github, wrong = repo?.state === "failed" || repo?.state === "stopped";
  if (repo) return (
    <List>
      <Row icon={<GitHubMark size={18} />} label={<button type="button" title={repo.name} onClick={() => openLink(repo.url)} className="flex max-w-full items-center gap-1 underline-offset-2 hover:underline"><span className="truncate">{repo.name}</span><ArrowUpRight size={12} className="shrink-0 text-muted-foreground" /></button>}
        value={repo.state === "copied" && repo.commit && repo.at !== null ? `Last copied ${repo.commit} ${since(repo.at, minute)}` : wrong ? undefined : repo.text ?? undefined}
        below={wrong && repo.text && <p role="alert" data-selectable className="pb-1 text-xs leading-[17px] [overflow-wrap:anywhere] text-destructive">{repo.text}</p>}>
        {repo.state === "failed" && <Button kind="quiet" disabled={busy} onClick={() => void run(appSettings.retryGithub(app.id))}>Try again</Button>}
        <Button kind="quiet" disabled={busy} onClick={() => void run(appSettings.disconnectGithub(app.id))}>Disconnect</Button>
      </Row>
      <ul>{changes.map(({ commit, title, at, url }) => (
        <li key={commit} className="flex min-h-8 items-center gap-3">
          <span title={title} className="min-w-0 flex-1 truncate">{title}</span>
          {url ? <button type="button" onClick={() => openLink(url)} className="font-mono text-[11px] text-muted-foreground underline-offset-2 hover:underline">{commit}</button> : <span className="font-mono text-[11px] text-muted-foreground">{commit}</span>}
          <span title={when(at)} className="w-[58px] shrink-0 text-right text-xs text-muted-foreground">{short(at)}</span>
        </li>
      ))}</ul>
    </List>
  );
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3">
      <GitHubMark size={24} />
      {step === "signing-in" ? <div role="status" className="flex h-7 items-center gap-2 text-muted-foreground">Finish in your browser<Button kind="plain" small onClick={() => void attempt(appSettings.cancelGithub(app.id))}>Cancel</Button></div>
        : step === "pick" ? <Menu begun label="Put the repository on" className="inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-[13px] font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50" trigger="Connect GitHub"
          items={[{ heading: "Put the repository on" }, ...accounts.map((a) => ({ label: a.login, icon: <Face of={a} />, note: a.organization ? "Organization" : undefined, onPick: () => void run(appSettings.pickGithub(app.id, a.id)) }))]} />
        : <Button disabled={busy || step === "connecting"} onClick={() => void run(appSettings.connectGithub(app.id))}>{step === "connecting" ? "Connecting…" : "Connect GitHub"}</Button>}
    </div>
  );
}
function Face({ of: { login, organization, picture } }: { of: GithubAccount }) {
  const shape = cn("size-4", organization ? "rounded-[4px]" : "rounded-full");
  return picture ? <img src={picture} alt="" className={shape} /> : <span aria-hidden className={cn(shape, "flex items-center justify-center bg-tint/14 text-[9px] leading-none font-medium")}>{login[0]?.toUpperCase()}</span>;
}

const GRID = "grid grid-cols-[minmax(0,1fr)_96px_96px] items-center";
const SPACES = ["preview", "live"] as const, SPACE = { preview: "Preview", live: "Live" };
const small = cn(inputClass, "h-7! px-2! text-xs!");
const onEscape = (shut: () => void) => (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); } };
/** What is typed here goes to Casuro and never comes back: a value is replaced, not read. */
function Secrets({ app, now: { secrets } }: Props) {
  const [at, setAt] = useState<string | null>(null), shut = () => setAt(null); // "+", or a name and its space
  return (
    <div className="flex flex-col gap-2">
      {(secrets.length > 0 || at === "+") && (
        <List>
          <div className={cn(GRID, "py-1 text-xs text-muted-foreground")}><span>Name</span><span className="px-2">Preview</span><span className="px-2">Live</span></div>
          {secrets.length > 0 && <ul>{secrets.map((s) => <Secret key={s.name} appId={app.id} secret={s} at={at} open={setAt} shut={shut} />)}</ul>}
          {at === "+" && <NewSecret appId={app.id} names={secrets.map((s) => s.name)} shut={shut} />}
        </List>
      )}
      {at !== "+" && <Button kind="quiet" className="self-start" onClick={() => setAt("+")}><Plus size={14} />Add</Button>}
    </div>
  );
}

function Secret({ appId, secret, at, open, shut }: { appId: string; secret: AppSecret; at: string | null; open: (at: string) => void; shut: () => void }) {
  const { name } = secret, space = SPACES.find((s) => at === `${name} ${s}`), { busy, run } = useBusy(), [value, setValue] = useState(""), { appSettings } = window.api;
  useEffect(() => setValue(""), [at]);
  const done = (what: Promise<unknown>) => void run(what).then((ok) => { if (ok) shut(); });
  return (
    <li>
      <div className={cn(GRID, "min-h-9")}>
        <span title={[name, secret.purpose, secret.host].filter(Boolean).join("\n")} className="truncate font-mono text-xs">{name}</span>
        {SPACES.map((s) => (
          <button key={s} type="button" aria-label={`${name}, ${SPACE[s]}: ${secret[s] ? "set" : "not set"}`} aria-expanded={s === space} onClick={() => (s === space ? shut() : open(`${name} ${s}`))}
            className={cn("h-7 w-full rounded-md px-2 text-left text-xs transition-colors hover:bg-tint/8 aria-expanded:bg-tint/8", secret[s] ? "tracking-[0.12em] text-muted-foreground" : secret.needed ? "font-medium text-destructive" : "text-muted-foreground")}>{secret[s] ? "••••••••" : "Not set"}</button>
        ))}
      </div>
      {space && (
        <form key={space} className="flex gap-1.5 pb-2" onKeyDown={onEscape(shut)} onSubmit={(e: FormEvent) => { e.preventDefault(); if (value && !busy) done(appSettings.saveSecret(appId, { name, [space]: value })); }}>
          <input autoFocus type="password" autoComplete="off" aria-label={`${SPACE[space]} value of ${name}`} placeholder={secret.host ? `Sent only to ${secret.host}` : `${SPACE[space]} value`} value={value} onChange={(e) => setValue(e.target.value)} className={cn(small, "min-w-0 flex-1")} />
          {secret[space] && <Button kind="plain" disabled={busy} className="text-destructive!" onClick={() => done(appSettings.removeSecret(appId, { name, space }))}>Remove</Button>}
          <Button type="submit" disabled={!value || busy}>Save</Button>
        </form>
      )}
    </li>
  );
}

function NewSecret({ appId, names, shut }: { appId: string; names: string[]; shut: () => void }) {
  const [name, setName] = useState(""), [preview, setPreview] = useState(""), [live, setLive] = useState(""), { busy, run } = useBusy(), taken = names.includes(name), ready = name !== "" && !taken && !!(preview || live) && !busy;
  const add = async (e: FormEvent) => { e.preventDefault(); if (ready && await run(window.api.appSettings.saveSecret(appId, { name, add: true, ...(preview && { preview }), ...(live && { live }) }))) shut(); };
  return (
    <form className="flex flex-col gap-1.5 py-2" onKeyDown={onEscape(shut)} onSubmit={(e) => void add(e)}>
      <div className={cn(GRID, "gap-1.5")}>
        <input autoFocus aria-label="Name" placeholder="API_KEY" value={name} maxLength={64} autoComplete="off" spellCheck={false} onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "_"))} className={cn(small, "font-mono")} />
        <input type="password" autoComplete="off" aria-label="Preview value" placeholder="Preview" value={preview} onChange={(e) => setPreview(e.target.value)} className={small} />
        <input type="password" autoComplete="off" aria-label="Live value" placeholder="Live" value={live} onChange={(e) => setLive(e.target.value)} className={small} />
      </div>
      <div className="flex items-center justify-end gap-1">{taken && <span role="alert" className="mr-auto text-xs text-destructive">It is there already</span>}<Button kind="plain" small onClick={shut}>Cancel</Button><Button type="submit" small disabled={!ready}>Add</Button></div>
    </form>
  );
}

const ROLES: { id: AppRole; label: string }[] = [{ id: "member", label: "Member" }, { id: "admin", label: "Admin" }];
function Access({ app, now: { people } }: Props) {
  const [email, setEmail] = useState(""), [role, setRole] = useState<AppRole>("member"), { busy, run } = useBusy(), field = useRef<HTMLInputElement>(null), { appSettings } = window.api, address = email.trim(), ready = /^\S+@\S+\.\S+$/.test(address) && !busy;
  const add = async (e: FormEvent) => { e.preventDefault(); if (ready && await run(appSettings.addPerson(app.id, { email: address, role }))) { setEmail(""); field.current?.focus(); } };
  return (
    <div className="flex flex-col gap-1">
      <form noValidate className="mt-1 flex gap-1.5" onSubmit={(e) => void add(e)}>
        <input ref={field} type="email" aria-label="Email address" placeholder="name@example.com" autoComplete="off" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} className={cn(inputClass, "flex-1")} />
        <Select label="Role" value={role} options={ROLES} onChange={setRole} /><Button type="submit" disabled={!ready}>Add</Button>
      </form>
      <List><ul>{people.map((p) => (
        <Row key={p.id} as="li" label={<span title={p.email} className="font-normal">{p.email}</span>}>
          {!p.joined && <Value className="mr-1 text-xs">Not signed in yet</Value>}
          <Select label={`Role of ${p.email}`} value={p.role} options={ROLES} onSave={(to) => appSettings.setPersonRole(app.id, p.id, to)} />
          <IconButton label={`Remove ${p.email}`} disabled={busy} onClick={() => void run(appSettings.removePerson(app.id, p.id))}><X size={14} /></IconButton>
        </Row>
      ))}</ul></List>
    </div>
  );
}
