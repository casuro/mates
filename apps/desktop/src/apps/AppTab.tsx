import { useEffect, useMemo, type ReactNode } from "react";
import { CallBar, CallButton } from "../call/CallBar";
import { typedInCall } from "../call/store";
import { Transcript, useItems } from "../Chat";
import { useScene } from "../first/scene";
import { CircleAlert, Cloud, Ellipsis, Folder, Laptop, Loader, Settings2 } from "../icons";
import { Button, iconButton, Menu } from "../kit";
import { attempt, cn } from "../lib";
import { ModelPicker } from "../ModelPicker";
import { useStill } from "../panels/ended";
import { useAppState, useSettings } from "../panes";
import { BELOW, COLUMN, Composer, GUTTER, hover, SignedOut } from "../Prompt";
import { modelsAt, placeName } from "../RunsOn";
import { askApp, publish } from "./ask";
import { useAppRow, useAppView } from "./data";
import { appMenu } from "./menu";
import { Questions } from "./Questions";
import type { AppRow, Item } from "../types";

const read = (id: string) => window.api.apps.chat(id), older = (id: string) => window.api.apps.older(id), nothingOlder = async () => false;

const plain = (words: string) => words.replace(/\s+/g, " ").trim();
/** The chat without its last word of a failure that stands over the prompt box, where all of it is said. */
function without(items: Item[] | null, failure: string | null | undefined) {
  const at = items && failure ? items.map((i) => i.kind === "error" && plain(i.text) === plain(failure)).lastIndexOf(true) : -1;
  return at < 0 ? items : items!.filter((_, i) => i !== at);
}

/** An app, filling its pane: the chat with its builder. Its preview is in the panel at the right (AppPanel.tsx). */
export function AppTab({ appId, active }: { appId: string; active: boolean }) {
  const app = useAppRow(appId);
  return app ? <Builder app={app} active={active} /> : null;
}

function Builder({ app, active }: { app: AppRow; active: boolean }) {
  const appId = app.id, view = useAppView(appId), said = useItems(appId, read), { shown: behind } = useSettings(), state = useAppState(), ended = useStill(app.where), still = !!useScene();
  const failure = view?.problem ?? (view?.publishing ? null : view?.publishError), items = useMemo(() => without(said, failure), [said, failure]);
  const { unread } = app;
  useEffect(() => {
    if (!unread || behind || ended) return;
    const see = () => { if (document.hasFocus()) void window.api.apps.seen(appId).catch(() => {}); };
    see();
    window.addEventListener("focus", see);
    return () => window.removeEventListener("focus", see);
  }, [unread, appId, behind, ended]);

  const at = app.going ?? app.where, moves = !!app.going && !!view && !view.kit, Where = at === "cloud" ? Cloud : Laptop, place = placeName(state, at);
  const busy = app.since !== null && !ended, builder = view?.builder ?? { name: "Builder", face: "penguin", avatar: null };
  const on = { app: true, id: appId, name: builder.name, face: builder.face, avatar: builder.avatar, status: view?.ask || app.status === "waiting" ? "waiting" as const : busy ? "working" as const : "idle" as const, doing: app.doing };
  return (
    <div data-chat className="@container flex min-h-0 min-w-0 flex-1 flex-col text-[13px] leading-5 text-chat-foreground">
      <Transcript mate={{ id: appId, name: builder.name, face: builder.face, avatar: builder.avatar, status: busy ? "working" : "idle", doing: busy ? app.doing : null, since: busy ? app.since : null }} items={items} replies={!ended} older={still ? nothingOlder : older} empty={null} />
      {view?.problem && <Trouble words={`This app could not be set up. ${view.problem}`} onAgain={ended ? undefined : () => window.api.apps.retry(appId)} />}
      {view?.publishError && !view.publishing && <Trouble words={`Publishing failed. ${view.publishError}`} onAgain={ended ? undefined : () => publish(appId)} />}
      {view?.ask && !ended && <div className={cn(BELOW, GUTTER)}><div className={COLUMN}><Questions key={view.ask.id} appId={appId} ask={view.ask} /></div></div>}
      {ended ? <SignedOut /> : <Composer id={appId} name={builder.name === "Builder" ? "the builder" : builder.name} busy={busy} turn={app.since} active={active} send={(text, more) => window.api.apps.send(appId, text, more).then(() => typedInCall(appId, text))} stop={() => window.api.apps.stop(appId)}
        call={{ bar: <CallBar of={on} />, button: <CallButton of={on} /> }}
        right={view && <ModelPicker value={view.runs ?? { on: "cloud" }} host={modelsAt(app.host)} state={state} onChange={(to) => attempt(window.api.apps.setRuns(appId, to))} className={cn("flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 font-medium text-chat-foreground", hover)} />}
        foot={<>
          <span title={place} className="flex min-w-0 shrink-[2] items-center gap-1 px-1.5">{moves ? <Loader size={13} className="shrink-0 animate-spin motion-reduce:animate-none" /> : <Where size={13} className="shrink-0" />}<span className="truncate">{place}</span></span>
          {view?.folder && <button type="button" title="Open its folder" onClick={() => void attempt(window.api.apps.openFolder(appId))} className={cn("flex h-[22px] min-w-0 items-center gap-1 rounded-md px-1.5 font-medium", hover)}><Folder size={13} className="shrink-0" /><span className="truncate">{app.name}</span></button>}
          <button type="button" onClick={() => askApp({ what: "settings", appId })} className={cn("ml-auto flex h-[22px] shrink-0 items-center gap-1 rounded-md px-1.5", hover)}><Settings2 size={13} className="shrink-0" />Manage</button>
        </>} />}
    </div>
  );
}

function Trouble({ words, onAgain }: { words: ReactNode; onAgain?: () => Promise<unknown> }) {
  return (
    <div className={cn(BELOW, GUTTER)}>
      <div role="alert" className={cn(COLUMN, "mb-2 flex items-start gap-2 pl-3")}>
        <CircleAlert size={16} className="mt-1 shrink-0 text-destructive" /><span data-selectable className="min-w-0 flex-1 py-0.5 [overflow-wrap:anywhere]">{words}</span>
        {onAgain && <Button kind="quiet" small onClick={() => void attempt(onAgain())}>Try again</Button>}
      </div>
    </div>
  );
}

/** Its menu, for the row over the pane. */
export function AppTools({ appId }: { appId: string }) {
  const app = useAppRow(appId), view = useAppView(appId), ended = useStill(app?.where), items = app?.mine ? appMenu(app, view, ended) : [];
  return items.length ? <Menu label="More" align="right" className={iconButton} trigger={<Ellipsis size={16} />} items={items} /> : null;
}
