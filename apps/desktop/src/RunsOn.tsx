import { ServerMark } from "./Account";
import { hostName, cloudName, isEnded } from "./cloud";
import { PlanMark } from "./kit";
import { AGENTS, remember, useRemembered } from "./lib";
import { ModelMark, modelOf } from "./ModelMark";
import type { Agent, Home, Host, Mate, Model, Runs, State } from "./types";

/** The tools on this Mac, in the order they are shown. */
export const TOOLS = Object.keys(AGENTS) as Agent[];
export const runsOf = ({ home, agent, model, effort, fast }: Mate): Runs => ({ on: home === "cloud" ? "cloud" : agent, model, effort, fast });
/** Whether a mate with this host may run on it. */
export const allows = (host: Host, on: Runs["on"]) => host === "dynamic" || (host === "cloud") === (on === "cloud");
/** Whether there is anything ready to run on there. */
export const hostReady = (state: State, host: Host) => host === "dynamic" || (host === "cloud" ? isIn(state) : !state.agents || TOOLS.some((a) => state.agents![a].ok));
/** An app's model does not depend on where it runs, but for the plans of this Mac, which Mates Cloud does not have: it is offered what a mate with this host is. */
export const modelsAt = (host: Host): Host => (host === "cloud" ? "cloud" : "dynamic");
/** On this Mac an app is also built on Casuro's models. */
export const appHostReady = (state: State, host: Host) => hostReady(state, host) || (host === "mac" && isIn(state));
/** Somebody is signed in, and the sign-in still holds. */
export const isIn = (state: State) => !!state.cloud.account && !isEnded(state);
export const placeName = (state: State, home: Home) => (home === "cloud" ? cloudName(state) : state.mac || "This Mac");
const homeOf = (runs: Runs): Home => (runs.on === "cloud" ? "cloud" : "mac");
/** What `Api.update` is told so that this mate runs on `to`: only what is new, all of it for another tool, which keeps nothing of the last one's, and "" for an effort that is the model's own again. With another home its next message is answered there. */
export function changeTo(mate: Mate, { on, model, effort, fast }: Runs): Parameters<typeof window.api.update>[1] {
  const was = runsOf(mate), home = homeOf({ on }), across = home !== mate.home, other = across || on !== was.on, moved = other || model !== was.model;
  return {
    ...(across && { home }), ...(moved && on !== "cloud" && { agent: on }), ...(moved && model && { model }),
    ...((other || effort !== was.effort) && { effort: effort ?? "" }), ...(on !== "cloud" && (other || !!fast !== !!was.fast) && { fast: !!fast }),
  };
}

/** Auto-mate is Mates Cloud's: what was kept with it runs on the first model of a server of one's own. */
const ownStandIn = (id: string, cloud: State["cloud"]) => (cloud.server?.own && id.startsWith("casuro/") ? cloud.models[0] : undefined);
/** A model of the cloud by its id, also one the organization has switched off (`Mate.modelOff`). */
export const cloudModel = (id: string, { cloud, mates }: State): Model => ownStandIn(id, cloud) ?? cloud.models.find((m) => m.id === id) ?? mates.find((m) => m.modelOff?.id === id)?.modelOff ?? modelOf(id);

/** What was picked last, else the first that is ready, of what the host allows. Undefined: nothing is. */
function startOn(state: State, last: Runs | null, host: Host): Runs | undefined {
  const { agents, agentModels, cloud } = state, models = isIn(state) && host !== "mac" ? cloud.models : [];
  if (last?.on === "cloud") { if (models.some((m) => m.id === last.model)) return last; }
  else if (last && (!agents || agents[last.on].ok)) {
    const all = agentModels[last.on].models;
    return !all.length || all.some((m) => m.id === last.model && !m.needs) ? last : { on: last.on };
  }
  const on = host === "cloud" ? undefined : TOOLS.find((a) => agents?.[a].ok);
  return on ? { on } : models[0] && { on: "cloud", model: models[0].id };
}
/** As it is kept: "claude", "claude:opus" or "cloud:casuro/auto". Older versions kept a plan, or a model's id alone. */
function readRuns(kept: string | null): Runs | null {
  if (!kept) return null;
  const [on, ...rest] = kept.split(":"), model = rest.join(":") || undefined;
  return on === "cloud" || TOOLS.includes(on as Agent) ? { on: on as Runs["on"], model } : { on: "cloud", model: kept };
}
/** What the next new mate runs on. How hard it thinks and Fast are not kept: Fast costs more, and is off until pressed. */
export function useLastRuns(state: State, host: Host): Runs | undefined {
  const last = useRemembered("runs-on"), before = useRemembered("agent"), mac = useRemembered("runs-on:mac"), cloud = useRemembered("runs-on:cloud"); // an older version kept only the plan
  const any = readRuns(last ?? before), there = host === "dynamic" || (any && allows(host, any.on)) ? any : readRuns(host === "mac" ? mac : cloud);
  return startOn(state, there, host);
}
/** Kept for its side too, for when the host leaves only that one. */
export function keepRuns(runs: Runs) {
  const { on, model } = runs, kept = model ? `${on}:${model}` : on;
  remember.set("runs-on", kept); remember.set(`runs-on:${homeOf(runs)}`, kept);
}

/** The mark of what a mate runs on: the server's where its model is not known, signed out. */
export function RunsMark({ runs, state, size = 14 }: { runs: Runs; state: State; size?: number }) {
  if (runs.on !== "cloud") return <PlanMark agent={runs.on} size={size} />;
  return runs.model ? <ModelMark model={cloudModel(runs.model, state)} size={size} /> : <ServerMark state={state} size={size} />;
}
export const runsName = (runs: Runs, state: State) => (runs.on === "cloud" ? (runs.model ? cloudModel(runs.model, state).name : hostName(state)) : AGENTS[runs.on].name);
