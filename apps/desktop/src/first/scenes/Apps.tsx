import { useState } from "react";
import { BuildingApp, PanelView, PublishButton } from "../../apps/AppPanel";
import { APPS_AT } from "../../edition-mark";
import { Cloud, Globe } from "../../icons";
import { cn } from "../../lib";
import type { AppRow, AppView, Item } from "../../types";
import { AppWindow } from "../AppWindow";
import { item, IVY, STATE } from "../made-up";
import { FULL, Pointer, Stage, useFilm, useTyped, type SceneProps } from "../stage";

const ID = "scene-time-off", LIVE = `https://time-off.${APPS_AT}`, ASK = "Publish it";
const BUILDING: Item[] = [item("p1", "user", "Make an app for time off", 4), item("p2", "step", "Updated the app: days.ts", 2.6), item("p2b", "step", "Updated the app: page.tsx", 2.2)];
const built = item("p3", "step", "Checked the app", 1.2), ready = item("p4", "mate", "It is ready. Everyone sees who is away.", 1), asked = item("p5", "user", ASK), out = item("p6", "mate", "It is live, for your team only.", -0.5);
const start = Date.now(), nothing = () => {};

/** Waits: the window, the app is there, the pointer, a press, the words, sent, and it is live. */
const FILM = [1300, 1500, 700, 850, 700, 800, 1500];
const SENT = FILM.slice(0, 6).reduce((sum, ms) => sum + ms, 0);
/** Ivy builds an app in its own chat. It is tried beside it, and published. The sidebar is put away, as beside a computer (Computer.tsx). */
export default function Apps({ playing }: SceneProps) {
  const at = useFilm(FILM, playing), there = at >= 2, asks = at >= 4, sent = at >= 6, live = at >= 7, draft = useTyped(ASK, at >= 5, 45), going = sent && !live;
  const [opened] = useState(() => Date.now()), since = sent ? opened + SENT : opened - 170_000;
  const app: AppRow = {
    id: ID, name: "Time off", cover: null, status: live ? "live" : there && !sent ? "ready" : "building", doing: live || (there && !sent) ? null : sent ? "Publishing" : "Writing the app", since: live || (there && !sent) ? null : since,
    url: live ? LIVE : null, unread: false, updatedAt: start, mine: true, host: "cloud", where: "cloud",
  };
  const view: AppView = {
    builder: IVY, problem: null, ask: null, preview: there ? "ready" : "building", previewUrl: null, canPublish: there && !sent, version: live ? 1 : null, publishing: going ? { version: 1, step: "starting" } : null,
    publishError: null, newData: null, runs: { on: "cloud", model: "casuro/auto" }, folder: null, kit: null,
  };
  const address = live ? LIVE : `https://time-off--preview.${APPS_AT}`, shows = live ? "Live v1" : "Preview";
  return (
    <Stage camera={FULL} width={844}>
      <AppWindow state={{ ...STATE, apps: [app] }} tabs={[ID]} appView={view} sidebar={false} panel="home" panelWidth={424} draft={sent ? "" : draft}
        items={[...BUILDING, ...(there ? [built, ready] : []), ...(sent ? [asked] : []), ...(live ? [out] : [])]}
        panelBody={
          <PanelView onFull={nothing} onHide={nothing} title="Time off" busy={!there} reload={there ? nothing : undefined} base={there ? address : null} at={there ? address : ""} onGo={nothing} out={{ label: "Open in browser", onClick: there ? nothing : undefined }}
            shows={shows} choices={[{ label: shows, icon: live ? <Globe size={14} /> : <Cloud size={14} />, checked: true, onPick: nothing }]} publishing={view.publishing}
            under={<><BuildingApp builder={view.builder} /><TimeOff on={there} more={asks} /></>} foot={there && !live && <PublishButton again={false} disabled={sent} />} />
        } />
      <Pointer x={at < 3 ? 640 : 776} y={at < 3 ? 440 : 132} press={at === 4} hidden={at < 2 || at >= 5} />
    </Stage>
  );
}

/** What Ivy made. It is the team's own app and looks like theirs, not like ours: the same in light and dark. */
function TimeOff({ on, more }: { on: boolean; more: boolean }) {
  return (
    <div className={cn("absolute inset-0 bg-[#f6f3ec] text-left text-sm leading-5 text-[#26332d] transition-opacity duration-500", !on && "opacity-0")}>
      <div className="flex h-14 items-end px-5 pb-1 font-semibold text-[#2f6b52]">Fern &amp; Pine</div>
      <div className="px-5 pt-3">
        <div className="flex items-center justify-between"><p className="text-[22px] leading-8 font-semibold tracking-tight">Time off</p><span className="flex h-9 items-center rounded-lg bg-[#2f6b52] px-3.5 font-medium text-white">Ask for days</span></div>
        <div className="mt-3">
          <Away name="Sam" days="Jan 5 to 9" word="Yes" /><Away name="Maya" days="Jan 14" word="Yes" /><Away name="Leo" days="Jan 19 to 21" word="Yes" />
          <div className={cn("grid transition-[grid-template-rows,opacity] duration-500 ease-[cubic-bezier(.22,1,.36,1)]", more ? "grid-rows-[1fr]" : "grid-rows-[0fr] opacity-0")}><div className="min-h-0 overflow-clip"><Away name="Priya" days="Jan 23 to 27" word="Asked" /></div></div>
        </div>
      </div>
    </div>
  );
}
const Away = ({ name, days, word }: { name: string; days: string; word: string }) => (
  <div className="flex h-15 items-center gap-3 border-t border-[#26332d]/10"><span className="w-20 font-medium">{name}</span><span className="text-[#26332d]/65 tabular-nums">{days}</span><span className={cn("ml-auto font-medium", word === "Yes" ? "text-[#2f6b52]" : "text-[#8a5210]")}>{word}</span></div>
);
