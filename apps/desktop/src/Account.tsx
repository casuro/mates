import { useCallback, useRef, useState } from "react";
import { Picture } from "./Avatar";
import { takeStep } from "./BlockedButton";
import { isEnded } from "./cloud";
import { Server } from "./icons";
import { Menu, type MenuItem } from "./kit";
import { attempt, cn, complain } from "./lib";
import { CloudMark } from "./edition-mark";
import { ask, openSettings } from "./panes";
import type { Account, State } from "./types";

/** To an older server of the person's own, whose email and password are typed in Settings: true when that is where they were taken. */
function toOwn(state: State) {
  if (!state.cloud.server?.own || state.cloud.server.browser) return false;
  ask(null);
  openSettings("servers");
  return true;
}
/** From a button that only shows the way in. */
export const signInNow = (state: State) => { if (!toOwn(state) && window.api.signIn) void attempt(window.api.signIn()); };

export const ServerMark = ({ state, size }: { state: State; size: number }) => (state.cloud.server?.own ? <Server size={size} /> : <CloudMark size={size} />);

/** Signing in, which happens in the person's own browser. */
export function useSignIn(state: State) {
  const [asked, setAsked] = useState(false), turn = useRef(0);
  const start = useCallback(async () => {
    const mine = ++turn.current;
    setAsked(true);
    // One that was cancelled or started over ends without a word.
    try { await window.api.signIn?.(); } catch (e) { if (mine === turn.current) complain(e); } finally { if (mine === turn.current) setAsked(false); }
  }, []);
  const cancel = useCallback(() => { turn.current++; setAsked(false); void window.api.signOut?.("signing-in").catch(complain); }, []);
  return { waiting: (!state.cloud.server?.own || !!state.cloud.server.browser) && (!state.cloud.account || isEnded(state)) && (asked || state.cloud.link === "signing-in"), start: () => { if (!toOwn(state)) void start(); }, cancel };
}

/** One row while nobody is signed in, or no longer: who it was, the way in, and what is awaited. */
export function SignInRow({ state, className }: { state: State; className?: string }) {
  const { waiting, start, cancel } = useSignIn(state), { account } = state.cloud;
  return (
    <button type="button" onClick={waiting ? cancel : start} className={cn("flex min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-worktree-sidebar-ring", className)}>
      {account ? <>
        <span title={account.name || account.email} className="shrink-0"><Picture of={{ name: account.name || account.email, picture: account.picture }} size={18} /></span>
        {account.workspace && <span title={account.workspace} className="shrink-0"><Picture whole of={{ name: account.workspace, picture: account.workspacePicture }} size={18} /></span>}
      </> : <ServerMark state={state} size={15} />}
      <span aria-live="polite" className="min-w-0 flex-1 truncate">{waiting ? "Finish in your browser" : "Sign in"}</span>
      {waiting && <span className="shrink-0 text-xs">Cancel</span>}
    </button>
  );
}

/** Who is signed in and for which organization: their workspaces, what is left to spend, and the way out. */
export function AccountButton({ account }: { account: Account }) {
  const name = account.name || account.email, credits = account.blocked ?? account.credits;
  const items: MenuItem[] = [
    ...(account.workspaces.length > 1 ? [{ heading: "Workspace" }, ...account.workspaces.map((w) => ({ label: w.name, checked: w.id === account.workspaceId, onPick: () => { if (w.id !== account.workspaceId) void window.api.openWorkspace?.(w.id).catch(complain); } })), "line" as const] : []),
    ...(credits ? [{ heading: credits }] : []),
    { label: "Sign out", onPick: () => void window.api.signOut?.().catch(complain) },
  ];
  return (
    <Menu label={account.workspace ? `${name}, ${account.workspace}` : name} items={items} className="flex h-6 min-w-0 items-center gap-1.5 rounded-md px-[3px] text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground aria-expanded:bg-accent/50 aria-expanded:text-foreground"
      trigger={<>
        <span title={name} className="shrink-0"><Picture of={{ name, picture: account.picture }} size={18} /></span>
        {account.workspace && <span title={account.workspace} className="flex min-w-0 items-center gap-1.5 pr-[5px]"><Picture whole of={{ name: account.workspace, picture: account.workspacePicture }} size={18} /><span className="truncate">{account.workspace}</span></span>}
      </>} />
  );
}

/** At the end of the bottom bar: whether Mates Cloud is in reach. */
export function LinkStatus({ state: { cloud: { link, account } } }: { state: State }) {
  const said = !account ? undefined : ({ ready: "Online", connecting: "Connecting", offline: "Offline" } as Partial<Record<typeof link, string>>)[link];
  return said ? <span role="status" className="flex items-center gap-1.5"><span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", link === "ready" ? "bg-casuro-green" : "bg-muted-foreground/60")} />{said}</span> : null;
}

/** Beside the account, when something of it waits for the person. */
export function CloudNote({ state: { cloud: { link, account } } }: { state: State }) {
  const said = link === "ready" ? account?.blocked : undefined;
  // What somebody new is to do is here, and why is in the account's menu.
  const [label, act] = link !== "ready" ? [] : account?.retry ? ["Try again", () => void window.api.makeOrganization?.().catch(complain)] as const : account?.step ? [account.step, takeStep] as const : [];
  if (label) return <button type="button" title={account?.blocked ?? undefined} onClick={act} className="ml-auto h-6 shrink-0 rounded-md px-1.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-worktree-sidebar-ring">{label}</button>;
  return said ? <span role="status" title={said} className="ml-auto flex min-w-0 items-center gap-1.5 pr-1 text-xs text-muted-foreground"><span aria-hidden className="size-1.5 shrink-0 rounded-full bg-casuro-orange" /><span className="truncate">{said}</span></span> : null;
}
