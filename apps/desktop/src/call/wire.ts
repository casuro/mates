// The window's side of a call: its microphone, its speaker and WebRTC, as the browser's is for the web app (apps/web/src/hooks/use-voice-call.ts).
import type { VoiceWire } from "../../../web/src/lib/mate-chat/voice-call";

/** `speaking`: the voice is heard now. */
export type CallWire = VoiceWire & { speaking: () => boolean };

// The parts of a voice, as steps of about 190 Hz, each brought to the same height.
const BANDS = [[1, 3, 1.6], [3, 8, 1.8], [8, 20, 2.4]] as const;
const PAUSE = 500; // ms of quiet between two words
function meter(stream: MediaStream) {
  const ctx = new AudioContext(), node = ctx.createAnalyser(), data = new Uint8Array(128);
  node.fftSize = 256; node.smoothingTimeConstant = 0.5;
  ctx.createMediaStreamSource(stream).connect(node);
  return { read: () => { node.getByteFrequencyData(data); return BANDS.map(([from, to, gain]) => { let sum = 0; for (let i = from; i < to; i++) sum += data[i]; return Math.min(1, Math.max(0, sum / (to - from) / 255 - 0.25) * gain); }); }, close: () => void ctx.close() };
}

export function windowWire(): CallWire {
  const pc = new RTCPeerConnection(), events = pc.createDataChannel("oai-events"), audio = new Audio();
  let mic: MediaStream | null = null, person: ReturnType<typeof meter> | null = null, voice: ReturnType<typeof meter> | null = null, over = false, spokeAt = 0;
  const stopMic = () => mic?.getTracks().forEach((t) => t.stop());
  const loud = () => { const now = voice?.read() ?? [0, 0, 0]; if (now.some((v) => v > 0)) spokeAt = Date.now(); return now; };
  return {
    connect: async (on, answer) => {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (over) return stopMic();
      for (const t of mic.getAudioTracks()) pc.addTrack(t, mic);
      person = meter(mic);
      pc.addEventListener("track", (e) => { const s = new MediaStream([e.track]); audio.srcObject = s; void audio.play().catch(() => {}); voice = meter(s); });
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
    levels: () => { const a = person?.read() ?? [0, 0, 0], b = loud(); return a.map((v, i) => Math.max(v, b[i])); },
    speaking: () => { loud(); return Date.now() - spokeAt < PAUSE; },
    close: () => {
      over = true;
      stopMic();
      audio.srcObject = null;
      person?.close(); voice?.close();
      person = voice = null;
      events.close(); pc.close();
    },
    reason: (e) => {
      const { name, message } = e as Error;
      return name === "NotAllowedError" ? "Allow the microphone for Mates in System Settings, under Privacy & Security" : name === "NotFoundError" ? "No microphone was found" : e instanceof DOMException || !message ? "The call could not start. Try again." : message;
    },
  };
}
