"use client";

// The browser's side of a voice call: its microphone, its speaker and WebRTC. What
// the call does with them is lib/mate-chat/voice-call.ts, which the iPhone app shares.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "../../convex/_generated/api";
import { voiceCall, type Voice, type VoiceAgent, type VoiceWire } from "@/lib/mate-chat/voice-call";

type Meter = { read: () => number[]; close: () => void };

// The parts of a voice, as steps of about 190 Hz, each brought to the same height.
const BANDS = [[1, 3, 1.6], [3, 8, 1.8], [8, 20, 2.4]] as const;
function meter(stream: MediaStream): Meter {
  const ctx = new AudioContext(), node = ctx.createAnalyser(), data = new Uint8Array(128);
  node.fftSize = 256; node.smoothingTimeConstant = 0.5;
  ctx.createMediaStreamSource(stream).connect(node);
  return { read: () => { node.getByteFrequencyData(data); return BANDS.map(([from, to, gain]) => { let sum = 0; for (let i = from; i < to; i++) sum += data[i]; return Math.min(1, Math.max(0, sum / (to - from) / 255 - 0.25) * gain); }); }, close: () => void ctx.close() };
}

function browserWire(): VoiceWire {
  const pc = new RTCPeerConnection(), events = pc.createDataChannel("oai-events"), audio = new Audio();
  const meters: Meter[] = [];
  let mic: MediaStream | null = null, over = false;
  const stopMic = () => mic?.getTracks().forEach((t) => t.stop());
  return {
    connect: async (on, answer) => {
      if (!navigator.mediaDevices) throw new DOMException("", "NotSupportedError");
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (over) return stopMic();
      for (const t of mic.getAudioTracks()) pc.addTrack(t, mic);
      meters.push(meter(mic));
      pc.addEventListener("track", (e) => { const s = new MediaStream([e.track]); audio.srcObject = s; void audio.play(); meters.push(meter(s)); });
      pc.addEventListener("connectionstatechange", () => { if (pc.connectionState === "failed") on.lost(); });
      events.addEventListener("message", ({ data }) => on.message(data));
      events.addEventListener("close", on.closed);
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.iceGatheringState !== "complete") await new Promise<void>((done) => { const t = setTimeout(done, 4000); pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); done(); } }); });
      if (over) return;
      const sdp = await answer(pc.localDescription!.sdp);
      if (!over) await pc.setRemoteDescription({ type: "answer", sdp });
    },
    send: (data) => { if (events.readyState === "open") events.send(data); },
    silence: () => { stopMic(); audio.muted = true; },
    mute: (on) => mic?.getAudioTracks().forEach((t) => { t.enabled = !on; }),
    levels: () => { const all = meters.map((m) => m.read()); return [0, 1, 2].map((i) => Math.max(0, ...all.map((v) => v[i]))); },
    close: () => {
      over = true;
      stopMic();
      audio.srcObject = null;
      meters.forEach((m) => m.close());
      events.close(); pc.close();
    },
    reason: (e) => {
      const { name } = e as Error;
      return name === "NotSupportedError" ? "This browser cannot make calls" : name === "NotAllowedError" ? "Allow the microphone for this site in your browser" : name === "NotFoundError" ? "No microphone was found"
        : e instanceof ConvexError && typeof e.data === "string" ? e.data : "The call could not start. Try again.";
    },
  };
}

export function useVoiceCall(conversation: string, agent: VoiceAgent): Voice {
  const [state, setState] = useState<Voice["state"]>("off");
  const [lines, setLines] = useState<Voice["lines"]>([]);
  const [problem, setProblem] = useState("");
  const [muted, setMuted] = useState(false);
  const off = useQuery(api.mates.index.callsOff);
  useEffect(() => { if (!problem) return; const t = setTimeout(() => setProblem(""), 9000); return () => clearTimeout(t); }, [problem]);

  // The call outlives renders: what it reads of the page is always the latest.
  const now = useRef(agent);
  useLayoutEffect(() => { now.current = agent; });
  const call = useRef<ReturnType<typeof voiceCall> | null>(null);

  const toggle = useCallback(() => {
    if (state !== "off") { call.current?.end(); return; }
    call.current?.drop();
    if (off) { setProblem(off); return; }
    setProblem(""); setLines([]); setState("connecting");
    const c = voiceCall(browserWire(), {
      agent: () => now.current,
      started: () => setState("on"),
      lines: setLines,
      ended: (why) => { setState("off"); setLines([]); setMuted(false); if (why) setProblem(why); },
    });
    call.current = c;
    void c.connect();
  }, [state, off]);
  // Leaving the conversation ends its call.
  useEffect(() => () => { call.current?.drop(); call.current = null; }, [conversation]);
  const levels = useCallback(() => call.current?.levels() ?? [0, 0, 0], []);
  const mute = useCallback(() => { call.current?.mute(!muted); setMuted(!muted); }, [muted]);
  const typed = useCallback((text: string) => call.current?.typed(text), []);
  return { state, lines, problem, toggle, typed, muted, mute, levels };
}
