import type { ReactNode } from "react";
import { signInNow } from "../Account";
import { APP_STATUS, openApp } from "../apps/AppFace";
import { askApp } from "../apps/ask";
import { appMenu } from "../apps/menu";
import { isEnded, waitingApps } from "../cloud";
import { ArrowUpRight, CircleAlert, Columns, Ellipsis, AppWindow, Lesson, Link, Plus, Share, Trash, type Icon } from "../icons";
import { Menu, type MenuItem } from "../kit";
import { ago, cn, mention, useNow } from "../lib";
import { askLesson, useLessons } from "../lessons/data";
import { shareLesson } from "../lessons/share";
import { open, useAppState, usePanes } from "../panes";
import { SideButton, SidebarSection, sideButton, sideRing } from "../SidebarSection";

/** One thing of the library, whatever its kind is. */
type Item = { id: string; kind: string; icon: Icon; name: string; at: number; on: boolean; /** How it stands, said with its name and by its mark. */ state?: string; mark?: ReactNode; fresh?: boolean; /** Missing where it cannot be opened. */ go?: () => void; /** Missing where it opens outside of the window. */ beside?: () => void; menu: MenuItem[] };

const Working = () => <span className="size-3 shrink-0 animate-spin rounded-full border-2 border-(--going)/25 border-t-(--going)! motion-reduce:border-(--going) dark:border-(--going)/30" />;
const Waiting = () => <span className="size-2 shrink-0 rounded-full bg-casuro-orange" />;

/** What mates and people made: each a line, with the icon of its kind. Signed out and without a lesson, only its heading. */
export function LibrarySection() {
  const state = useAppState(), { apps, cloud, wingmate } = state, ended = isEnded(state), { appId, lessonId } = usePanes(), { list: lessons } = useLessons(), now = useNow(30_000);
  if (!apps && cloud.account && !wingmate) return null;
  const items: Item[] = [
    ...(apps ?? []).map((a): Item => {
      const still = ended && a.where === "cloud", quiet = still && a.status !== "failed";
      return {
        id: a.id, kind: "App", icon: AppWindow, name: a.name, at: a.since ?? a.updatedAt, on: a.id === appId, state: quiet && (a.status === "building" || a.status === "waiting") ? undefined : a.doing || APP_STATUS[a.status], fresh: a.unread,
        mark: !a.mine || quiet ? undefined : a.status === "building" ? <Working /> : a.status === "waiting" ? <Waiting /> : a.status === "failed" ? <CircleAlert size={12} className="shrink-0 text-destructive" /> : undefined,
        ...((a.mine || a.url) && { go: () => openApp(a) }), ...(a.mine && { beside: () => open({ appId: a.id }, "beside") }), menu: a.mine ? appMenu(a, undefined, still) : [],
      };
    }),
    ...(lessons ?? []).map((l): Item => ({
      id: `lesson:${l.id}`, kind: "Lesson", icon: Lesson, name: l.title, at: l.updatedAt, on: l.id === lessonId, go: () => open({ lessonId: l.id }), beside: () => open({ lessonId: l.id }, "beside"),
      menu: [{ label: "Share", icon: <Share size={16} />, onPick: () => void shareLesson(l.id, state).then((copied) => { if (copied) mention("Link copied"); }) }, { label: "Delete", icon: <Trash size={16} />, danger: true, onPick: () => askLesson({ what: "remove", lesson: l }) }],
    })),
  ].sort((a, b) => b.at - a.at);
  const newApp = () => { if (apps) askApp({ what: "new" }); else signInNow(state); };
  return (
    <SidebarSection id="apps" title="Library" count={items.length} least={Math.min(items.length, 3) * 32} chosen={items.find((i) => i.on)?.id} waiting={waitingApps(state).length > 0}
      actions={!lessons ? <SideButton label="New app" icon={Plus} onClick={newApp} />
        : <Menu label="Add to Library" align="right" className={sideButton} trigger={<Plus size={14} />} items={[{ label: "New app", icon: <AppWindow size={15} />, onPick: newApp }, { label: "New lesson", icon: <Lesson size={15} />, onPick: () => open({ lessonId: "" }) }, { label: "Add from link", icon: <Link size={15} />, onPick: () => askLesson({ what: "link" }) }]} />}>
      {items.length > 0 && <ul>{items.map((i) => <Row key={i.id} item={i} time={ago(i.at, now)} />)}</ul>}
    </SidebarSection>
  );
}

const shown = "group-hover/row:opacity-100 group-hover/row:pointer-events-auto group-has-[:focus-visible]/row:opacity-100 group-has-[:focus-visible]/row:pointer-events-auto group-has-[[aria-expanded=true]]/row:opacity-100 group-has-[[aria-expanded=true]]/row:pointer-events-auto";
const away = "group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0 group-has-[[aria-expanded=true]]/row:opacity-0";

function Row({ item: { kind, icon: I, name, on, state, mark, fresh: unread, go, beside, menu }, time }: { item: Item; time: string }) {
  const fresh = unread && !on;
  return (
    <li className={cn("group/row relative rounded-md", on ? "bg-tint/7.5 dark:bg-tint/9" : "hover:bg-tint/4.5 dark:hover:bg-tint/5.5")}>
      <button type="button" title={state ? `${name}, ${state}` : name} aria-current={on || undefined} disabled={!go} onClick={go} className={cn("flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left", sideRing)}>
        <I size={16} strokeWidth={1.75} className="shrink-0 text-muted-foreground" /><span className="sr-only">{kind}</span>
        <span className={cn("min-w-0 flex-1 truncate text-[13px] leading-5", fresh ? "font-medium text-foreground" : on ? "text-foreground" : "text-foreground/80")}>{name}</span>
        {state && <span className="sr-only">{state}</span>}{fresh && <span className="sr-only">New message</span>}
        <span aria-hidden className={cn("flex min-w-[2.5em] shrink-0 items-center justify-end text-3xs leading-none whitespace-nowrap text-muted-foreground tabular-nums group-hover/row:min-w-12 group-has-[:focus-visible]/row:min-w-12 group-has-[[aria-expanded=true]]/row:min-w-12", away)}>{mark ?? time}</span>
      </button>
      <div className={cn("pointer-events-none absolute top-1 right-1 flex text-muted-foreground opacity-0", shown)}>
        {beside ? <SideButton label={`Open ${name} beside`} icon={Columns} onClick={beside} className="hover:text-foreground" /> : go && <SideButton label={`Open ${name}`} icon={ArrowUpRight} onClick={go} className="hover:text-foreground" />}
        {menu.length > 0 && <Menu label={`More for ${name}`} align="right" className={cn(sideButton, "hover:text-foreground")} trigger={<Ellipsis size={16} />} items={menu} />}
      </div>
    </li>
  );
}
