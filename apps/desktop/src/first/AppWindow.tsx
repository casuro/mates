import type { ReactNode } from "react";
import { Desk } from "../Desk";
import { StateContext, type Tab } from "../panes";
import type { State } from "../types";
import { LAST, STATE, USAGE } from "./made-up";
import { SceneContext, type Scene } from "./scene";

type Shown = Omit<Partial<Scene>, "body" | "tabs">;
/**
 * The whole window of the app, 960 x 540 on the Stage: the real one (Desk.tsx), with what a scene tells it. Everything may change while it plays.
 * `tabs`: the ids of mates and apps in `state`, or "activity". `front`: the one in front, whose row in the sidebar is on; missing, the first.
 * `children`: what is in the pane. Without them it is the chat of the mate in front, with `items` and `draft` (Scene has the rest).
 */
export function AppWindow({ state = STATE, tabs, front = tabs[0], last = LAST, wingmate = QUIET, usage = USAGE, children, ...more }: Shown & { state?: State; tabs: string[]; children?: ReactNode }) {
  const open = tabs.map((id): Tab => (id === "activity" ? { id, page: id } : state.apps?.some((a) => a.id === id) ? { id, appId: id } : { id, mateId: id }));
  return (
    <SceneContext value={{ tabs: open, front, last, wingmate, usage, body: children, ...more }}>
      <StateContext value={state}>
        <div className="relative flex min-w-0 flex-1 flex-col bg-shell-frame">
          <Desk state={state} settings={false} />
          {/* The system draws these on the real one. */}
          <span className="absolute top-3 left-[13px] flex gap-2">{["#ff5f57", "#febc2e", "#28c840"].map((c) => <i key={c} className="size-3 rounded-full" style={{ background: c }} />)}</span>
        </div>
      </StateContext>
    </SceneContext>
  );
}
const QUIET = { on: true };
