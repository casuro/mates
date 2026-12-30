import { useAppState } from "./panes";
import type { Can, Home, Mate, State } from "./types";

/** What a mate that is not in the list has: one just made, or just gone. */
const NONE: Can = { agents: false, models: false, browser: false, computer: false, phone: false, notes: false, files: false, writeRoutines: false, clearChat: false, known: false, approvals: [] };
export const canOf = (state: State, mateId: string | undefined | null): Can => state.mates.find((m) => m.id === mateId)?.can ?? NONE;
/** What this mate has: a part that is false is not drawn. */
export const useCan = (mateId: string | undefined | null) => canOf(useAppState(), mateId);

/** What the server the person signs in to is called. */
export const cloudName = ({ cloud }: State) => cloud.server?.name ?? "Mates Cloud";
/** The same where the hosted service is meant as a whole, as beside Claude and Codex. */
export const hostName = (state: State) => (state.cloud.server?.own ? cloudName(state) : "Mates");
/** Nobody is known on this Mac: never signed in to Mates Cloud. */
export const isOut = (state: State) => !state.cloud.account;
/** Signed out, or the sign-in ended by itself: everything is as last seen, for viewing only, until the person signs in. */
export const isEnded = ({ cloud }: State) => !!cloud.account && (cloud.link === "ended" || cloud.link === "signing-in");
/** Mates Cloud is out of reach, or not there yet: its mates and apps are as last seen. */
export const isAway = (state: State) => !isOut(state) && state.cloud.link !== "ready";
/** This Mac has no network, so nobody can answer. App.tsx draws everything again when that changes. */
export const isCut = () => !navigator.onLine;
/**
 * Nobody can answer for it now: Mates Cloud is out of reach and this Mac does not stand in, or there is no network at all. It is as last
 * seen, and nothing can be asked of it. One at work on this Mac when the network goes is still shown at work: it can be stopped and answered.
 */
export const isOffline = (mate: Pick<Mate, "home" | "held" | "status">, state: State) => (mate.home === "cloud" ? !!mate.held || isEnded(state) || state.cloud.link === "offline" || isCut() : isCut() && mate.status === "idle");
/**
 * Whether the list of mates of this home is whole. Until it is, one that is missing may still come: its tab
 * and what is remembered of it stay.
 */
export const isWhole = (state: State, home: Home) => home === "mac" || state.cloud.link === "ready" || state.cloud.link === "signed-out";
/** A plan mates on this Mac can run on, or somebody signed in: there is something to make a mate with. */
export const canMake = (state: State) => !isOut(state) || !!state.agents?.claude.ok || !!state.agents?.codex.ok;

/** No mate, and nothing one could run on: the window shows how to get that, and there is nothing yet to search or see. */
export const isBare = (state: State) => !state.mates.length && !canMake(state);
/** The person's own apps whose builder waits for an answer: signed out, only those on this Mac can be answered. */
export const waitingApps = (state: State) => (state.apps ?? []).filter((a) => a.mine && a.status === "waiting" && !(a.where === "cloud" && isEnded(state)));
