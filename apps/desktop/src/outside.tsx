import { isEnded } from "./cloud";
import { openSettings } from "./panes";
import { WhoMark } from "./projects/WhoMark";
import type { OutsideKind, State } from "./types";

// The agents outside Casuro that a person's mates may give tasks to: their names, their marks, and which can be connected now.

export const NAMES: Record<OutsideKind, string> = { grok_bot: "Grok Bot", muse: "Muse", dots: "Dots" };
export const KINDS = Object.keys(NAMES) as OutsideKind[];
export const AgentMark = ({ kind, size = 24 }: { kind: OutsideKind; size?: number }) => <WhoMark who={{ kind: "outside", id: kind, name: NAMES[kind], agentKind: kind }} size={size} />;

/** Dots signs in to an account, which a server of the person's own has none of. */
export const kindsAt = ({ cloud }: State) => (cloud.server?.own ? KINDS.filter((k) => k !== "dots") : KINDS);
/** There can be several of each, but only one Dots. */
export const canConnect = (state: State) => (state.outside && !isEnded(state) ? kindsAt(state).filter((k) => k !== "dots" || !state.outside!.includes(k)) : []);
/** For a menu: each that can be connected, and its window over Settings > Agents. */
export const connecting = (state: State, size: number) => canConnect(state).map((kind) => ({ kind, label: `Connect ${NAMES[kind]}`, icon: <AgentMark kind={kind} size={size} />, go: () => openSettings("outside-agents", kind) }));
