// What the car's screen says. CarPlay gives an app of this kind one voice
// screen and a list, and Apple wants no answer on either, in words or pictures:
// so there is who one talks to, and how the call stands, and nothing of what
// was said. Pure; tests/mobile-car.test.mjs.

export type CarAction = { id: "talk" | "mute" | "end"; title: string; symbol: string };
export type CarPhase = { id: string; title: string; image?: string; actions: CarAction[] };
/** As modules/car/ios/CarModule.swift reads it. */
export type CarVoice = { key: string; phases: CarPhase[]; phase: string; list?: string };

export type CarMate = { id: string; name: string; image?: string; working?: string };
/** Why nobody can be talked to now; each is done on the phone, by somebody who has stopped. */
export type CarObstacle = "starting" | "signed-out" | "mac" | "unfinished" | "no-mates" | "microphone";
export type CarCall = { state: "off" | "connecting" | "on"; muted: boolean; busy: boolean; problem: string };

const OBSTACLES: Record<CarObstacle, string> = {
  starting: "One moment",
  "signed-out": "Sign in to Mates on your iPhone first",
  mac: "Talking works with Mates Cloud or your own server",
  unfinished: "Finish setting up Mates on your iPhone first",
  "no-mates": "Make a mate on your iPhone first",
  microphone: "Start one call on your iPhone first, to allow the microphone",
};

const TALK: CarAction = { id: "talk", title: "Talk", symbol: "mic.fill" };
const END: CarAction = { id: "end", title: "End", symbol: "phone.down.fill" };
const MUTE: CarAction = { id: "mute", title: "Mute", symbol: "mic.slash.fill" };
const UNMUTE: CarAction = { id: "mute", title: "Unmute", symbol: "mic.fill" };

export function obstacleScreen(obstacle: CarObstacle): CarVoice {
  // The microphone may have been allowed meanwhile.
  const actions = obstacle === "microphone" ? [TALK] : [];
  return { key: obstacle, phase: obstacle, phases: [{ id: obstacle, title: OBSTACLES[obstacle], actions }] };
}

export function callScreen(mate: CarMate, call: CarCall, several: boolean): CarVoice {
  const { name, image, working = image } = mate;
  // A sentence about what went wrong is on the screen until the next call, so it is part of what the screen is.
  const problem = call.state === "off" ? call.problem : "";
  const phases: CarPhase[] = [
    { id: "rest", title: problem || `Talk to ${name}`, image, actions: [TALK] },
    { id: "connecting", title: `Calling ${name}`, image, actions: [END] },
    { id: "listening", title: `${name} is listening`, image, actions: [MUTE, END] },
    { id: "working", title: `${name} is working on it`, image: working, actions: [MUTE, END] },
    { id: "muted", title: "Microphone off", image, actions: [UNMUTE, END] },
  ];
  const phase =
    call.state === "off" ? "rest" : call.state === "connecting" ? "connecting" : call.muted ? "muted" : call.busy ? "working" : "listening";
  return { key: ["call", mate.id, name, several, problem].join("\n"), phases, phase, ...(several ? { list: "Mates" } : {}) };
}
