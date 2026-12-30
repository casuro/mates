import { createContext, useContext, type ReactNode } from "react";
import type { AppView, Item, Phone, PhoneApi, PhoneCall, PlanUsage, Wingmate } from "../types";
import type { PanelName, Tab } from "../panes";

/**
 * What the app shows in a scene of the first start (AppWindow.tsx), in place of what is open, was said and is asked of the
 * main process. The app's own parts read it, so a scene is the real window and nothing in it reaches out.
 */
export type Scene = {
  /** The tabs, and the id of the one in front: its row in the sidebar is on too. */
  tabs: Tab[]; front: string;
  /** What is in the pane. Missing: the chat of the mate in front, with `items`. */
  body?: ReactNode;
  items?: Item[];
  /** What the tab of the app in front knows of it, beside its row in `state`. */
  appView?: AppView;
  /** What stands in the message box. */
  draft?: string;
  /** False: the person has put the sidebar away. */
  sidebar?: boolean;
  /** What the panel at the right shows. Missing: there is no panel. `panelBody`: in place of what that part draws itself. */
  panel?: PanelName; panelBody?: ReactNode; panelWidth?: number;
  /** On the mate's computer, in "computer". */
  screen?: ReactNode;
  /** In "phone": its number and its calls, and of the one that is unfolded what was said. */
  phone?: { of: Phone; calls: PhoneCall[]; open: string | null; said: Awaited<ReturnType<PhoneApi["said"]>> };
  /** The last thing said in each chat, for the sidebar. */
  last?: Record<string, Item | null>;
  wingmate?: Wingmate; usage?: PlanUsage[];
};
export const SceneContext = createContext<Scene | null>(null);
export const useScene = () => useContext(SceneContext);
