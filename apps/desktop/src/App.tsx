import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, X } from "./icons";
import { AppDialogs } from "./apps";
import { hostName, isBare, isWhole } from "./cloud";
import { Confirm, Dialog, IconButton, onTop } from "./kit";
import { attempt, cn, complain, dismissComplaint, remember, useComplaint } from "./lib";
import { Desk } from "./Desk";
import { FirstRun } from "./first/FirstRun";
import { EditMate, NewMate } from "./MateForm";
import { ask, close, closeSettings, keepOpen, lastMate, open, openSettings, StateContext, step, toggleSidebar, useAsked, usePanes, useRememberMate, useSettings } from "./panes";
import { HOME, restoreDrafts, write } from "./Prompt";
import { openCard } from "./projects/card-to-open";
import { useRememberProject } from "./projects/data";
import { ShareMate } from "./ShareMate";
import { LessonDialogs } from "./lessons/Dialogs";
import { askLesson, readLessons } from "./lessons/data";
import { ProjectDialogs } from "./projects/Dialogs";
import { QuickSwitch } from "./QuickSwitch";
import { hush } from "./speech";
import type { State } from "./types";

export function App() {
  const [state, setState] = useState<State | null>(null);
  const { panes, tab } = usePanes(), asked = useAsked(), { shown: settings } = useSettings(), complaint = useComplaint();
  useRememberMate();
  useRememberProject(state);

  useEffect(() => {
    let heard = false, last: State | null = null, wanted: Parameters<Parameters<typeof window.api.onOpen>[0]>[0] | null = null;
    const show = (id: NonNullable<typeof wanted>) => {
      if (typeof id !== "string" && !("projectId" in id)) {
        if (!last) return false;
        if ("trouble" in id) complain(id.trouble);
        else if (!last.wingmate) {
          if (!last.agents) return false; // it is known once the AI apps were looked for, which a link that starts the app comes before
          complain("Lessons need Wingmate, which is not on this Mac.");
        } else if ("lessonLink" in id) askLesson({ what: "link", link: id.lessonLink });
        else void readLessons().then(() => open(id)); // a tab without its lesson in the list would close
        return true;
      }
      if (typeof id !== "string") {
        if (!last?.projects?.some((p) => p._id === id.projectId)) return false;
        open({ projectId: id.projectId }); openCard(id.projectId, id.cardId);
        return true;
      }
      const to = last?.mates.some((m) => m.id === id) ? { mateId: id } : last?.apps?.some((a) => a.id === id) ? { appId: id } : null;
      if (to) open(to);
      return !!to;
    };
    const take = (s: State) => { setState(s); last = s; if (wanted && show(wanted)) wanted = null; };
    const off = [
      restoreDrafts(),
      // Before the state is asked for: a notification clicked while the window was closed is told right after.
      window.api.onOpen((id) => { if (!show(id)) wanted = id; }),
      window.api.onState((s) => { heard = true; take(s); }),
      window.api.onSettings?.((page) => openSettings(page)) ?? (() => {}),
    ];
    void window.api.state().then((s) => { if (!heard) take(s); }, (e) => setState(() => { throw e; })); // the error screen, not an empty window
    const net = () => setState((s) => s && { ...s }); // `isCut` is another now
    window.addEventListener("online", net); window.addEventListener("offline", net);
    return () => { off.forEach((f) => f()); window.removeEventListener("online", net); window.removeEventListener("offline", net); };
  }, []);

  const mates = state?.mates, apps = state?.apps, projects = state?.projects, whole = !!state && isWhole(state, "cloud"), bare = !!state && isBare(state), started = useRef(false);
  useEffect(() => {
    if (!mates) return;
    const ids = mates.map((m) => m.id);
    if (whole) remember.keepOnly(ids);
    keepOpen([...ids, ...(apps ?? []).map((a) => a.id), ...(projects ?? []).map((p) => p._id)], whole);
    // Something to begin with: the last mate. With none, the home screen makes the first.
    if (bare || settings || started.current) return;
    if (panes.every((p) => p.tabs.length === 0)) {
      const last = mates.find((m) => m.id === lastMate()) ?? mates[0];
      if (last) open({ mateId: last.id }); else if (!whole) return;
    }
    started.current = true;
  }, [mates, apps, projects, panes, whole, bare, settings]);

  // What was written before there was a mate to tell it goes to the new one, as soon as that is in the list.
  const [first, setFirst] = useState<{ id: string; words: string } | null>(null), made = !!first && !!mates?.some((m) => m.id === first.id);
  useEffect(() => {
    if (!made || !first) return;
    setFirst(null); remember.set("home-to", first.id); write(HOME, "");
    window.api.send(first.id, first.words).catch((e) => { complain(e); write(first.id, first.words); });
  }, [made, first]);

  useEffect(() => {
    if (!complaint) return;
    const t = setTimeout(dismissComplaint, complaint.fine ? 2500 : 7000);
    return () => clearTimeout(t);
  }, [complaint]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!mates || !e.metaKey || e.altKey || e.ctrlKey || document.querySelector("dialog[open]")) return;
      if (e.key === "," || (settings && e.key === "w")) { e.preventDefault(); if (settings) closeSettings(); else openSettings(); return; }
      if (settings) return; // its own window for now
      if (bare && e.key !== "b" && e.key !== "w") return; // nothing yet to go to
      const nth = /^[1-9]$/.test(e.key) ? mates[Number(e.key) - 1] : undefined;
      if (e.shiftKey) { if (e.code === "BracketLeft") step(-1); else if (e.code === "BracketRight") step(1); else return; }
      else if (nth) open({ mateId: nth.id });
      else if (e.key === "b") toggleSidebar();
      else if (e.key === "n") ask({ what: "new" });
      else if (e.key === "k") ask({ what: "switch" });
      else if (e.key === "\\") ask({ what: "switch", where: "beside" });
      else if (e.key === "w" && tab) close(tab.id);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [mates, tab, bare, settings]);

  if (!state) return <div className="drag h-full" />;

  const target = asked && "mateId" in asked ? state.mates.find((m) => m.id === asked.mateId) : undefined, done = () => ask(null);

  return (
    <StateContext value={state}><div className="flex h-full flex-col bg-shell-frame">
      <Desk state={state} settings={settings} />

      {asked?.what === "switch" && <QuickSwitch state={state} where={asked.where} onClose={done} />}
      {asked?.what === "new" && !bare && <Dialog title="New mate" form onClose={done}><NewMate state={state} template={asked.template} onMade={(id) => { done(); if (asked.words) setFirst({ id, words: asked.words }); open({ mateId: id }, asked.where); }} /></Dialog>}
      {asked?.what === "edit" && target && <Dialog title="Edit" form onClose={done}><EditMate state={state} mate={target} onDone={done} onRemove={() => ask({ what: "remove", mateId: target.id })} /></Dialog>}
      {asked?.what === "share" && target && <ShareMate mate={target} copy={asked.copy} onClose={done} />}
      {asked?.what === "clear" && target && <Confirm title="Clear this chat?" yes="Clear" onClose={done} onYes={async () => { hush(); if (await attempt(window.api.clearChat(target.id))) done(); }} />}
      {asked?.what === "remove" && target && <Confirm title={`Remove ${target.name}?`} yes="Remove" onClose={done} onYes={async () => { hush(); if (await attempt(window.api.remove(target.id))) { write(target.id, ""); done(); } }}><p>It goes from {target.removes.map((s) => (s === "cloud" ? hostName(state) : "this Mac")).sort().join(" and ")}, with its {target.removes.includes("mac") ? "chat, routines and notes" : "chat and routines"}.</p></Confirm>}

      <FirstRun state={state} />
      <AppDialogs />
      <ProjectDialogs />
      <LessonDialogs />

      {/* Where no live page can be over it: at the foot of the sidebar's side, or over the window of the first start. */}
      <div role="status">
        {complaint && (
          <div ref={onTop} popover="manual" className={cn("fixed inset-auto bottom-8 left-2 m-0 w-[244px]", "in-[body:has([data-first-run])]:inset-x-0 in-[body:has([data-first-run])]:top-2 in-[body:has([data-first-run])]:bottom-auto in-[body:has([data-first-run])]:mx-auto in-[body:has([data-first-run])]:w-fit in-[body:has([data-first-run])]:max-w-[640px] appear flex items-start gap-2 rounded-lg bg-casuro-dark py-[1px] pr-1 pl-2.5 text-casuro-dark-foreground")}>
            {complaint.fine ? <Check size={16} className="mt-[5px] shrink-0" /> : <CircleAlert size={16} className="mt-[5px] shrink-0" />}
            <span data-selectable title={complaint.text} className="min-w-0 flex-1 py-1 break-words">{complaint.text}</span>
            <IconButton label="Dismiss" onClick={dismissComplaint} className="text-inherit! hover:bg-casuro-dark-foreground/15!"><X size={14} /></IconButton>
          </div>
        )}
      </div>
    </div></StateContext>
  );
}
