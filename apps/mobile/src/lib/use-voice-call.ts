import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState, LayoutAnimation } from "react-native";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { voiceCall, type Voice, type VoiceAgent } from "./mate-chat";
import { phoneWire } from "./voice-wire";

// The phone's counterpart of apps/web/src/hooks/use-voice-call.ts. Three things
// are the phone's own: the screen stays on during a call, putting the app
// away ends it, since iOS would suspend it with the call still being billed,
// and the message box turns into the call's controls in one motion.

// In the car (src/car) none of the three is so: the phone may be locked, and
// the car's screen says when to end.

/** The one call there is. The car's and the phone's are never on at the same time: another one ends it. */
let running: { end(why?: string): void } | null = null;
export const callRunning = (): boolean => running !== null;

const AWAKE = "voice-call";
/** Lines of the call kept: its transcript scrolls. */
const ROOM = 60;

const FADE = { type: "easeInEaseOut", property: "opacity" } as const;
const GLIDE = { duration: 260, create: FADE, update: { type: "easeInEaseOut" }, delete: FADE } as const;

/** Animates the layout change about to be made; does nothing under Reduce Motion. */
function useGlide(): () => void {
  const still = useRef(false);
  useEffect(() => {
    const set = (on: boolean) => {
      still.current = on;
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(set);
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", set);
    return () => subscription.remove();
  }, []);
  return useCallback(() => {
    if (!still.current) LayoutAnimation.configureNext(GLIDE);
  }, []);
}

export function useVoiceCall(conversation: string, agent: VoiceAgent, inCar = false): Voice {
  const [state, setState] = useState<Voice["state"]>("off");
  const [lines, setLines] = useState<Voice["lines"]>([]);
  const [problem, setProblem] = useState("");
  const [muted, setMuted] = useState(false);
  useEffect(() => { if (!problem) return; const t = setTimeout(() => setProblem(""), 9000); return () => clearTimeout(t); }, [problem]);

  // The call outlives renders: what it reads of the page is always the latest.
  const now = useRef(agent);
  useLayoutEffect(() => { now.current = agent; });
  const call = useRef<ReturnType<typeof voiceCall> | null>(null);
  const glide = useGlide();

  const toggle = useCallback(() => {
    if (state !== "off") { call.current?.end(); return; }
    call.current?.drop();
    running?.end("The call went on elsewhere");
    if (!inCar) glide();
    setProblem(""); setLines([]); setState("connecting");
    const c = voiceCall(phoneWire(inCar), {
      agent: () => now.current,
      started: () => setState("on"),
      lines: setLines,
      room: ROOM,
      ended: (why) => { if (running === c) running = null; if (!inCar) glide(); setState("off"); setLines([]); setMuted(false); if (why) setProblem(why); },
    });
    call.current = c;
    running = c;
    void c.connect();
  }, [state, glide, inCar]);
  // Leaving the conversation ends its call.
  useEffect(() => () => { call.current?.drop(); call.current = null; }, [conversation]);
  const levels = useCallback(() => call.current?.levels() ?? [0, 0, 0], []);
  const mute = useCallback(() => { call.current?.mute(!muted); setMuted(!muted); }, [muted]);
  const typed = useCallback((text: string) => call.current?.typed(text), []);

  const calling = state !== "off";
  useEffect(() => {
    if (!calling || inCar) return;
    void activateKeepAwakeAsync(AWAKE).catch(() => undefined);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background") call.current?.end("The call ended when you left the app");
    });
    return () => {
      subscription.remove();
      void deactivateKeepAwake(AWAKE).catch(() => undefined);
    };
  }, [calling, inCar]);
  return { state, lines, problem, toggle, typed, muted, mute, levels };
}
