import { ConvexError } from "convex/values";
import { requireNativeModule } from "expo";
import { mediaDevices, RTCPeerConnection, type MediaStream } from "react-native-webrtc";
import type { VoiceWire } from "./mate-chat";

// The phone's side of a voice call: its microphone, its speaker and WebRTC.
// The browser's is in apps/web/src/hooks/use-voice-call.ts; what the call
// does with either is shared (lib/mate-chat/voice-call.ts).

/** How often the loudness is read: often enough for bars to follow a voice. */
const LEVELS_EVERY_MS = 120;

export function phoneWire(inCar = false): VoiceWire {
  // Out loud, or into headphones when connected, or through the car (modules/call-audio).
  const audio = requireNativeModule<{ useSpeaker(): void; useCar(): void }>("CallAudio");
  if (inCar) audio.useCar();
  else audio.useSpeaker();
  const pc = new RTCPeerConnection();
  const events = pc.createDataChannel("oai-events");
  let mic: MediaStream | null = null;
  let over = false;
  let loud = 0;
  let meter: ReturnType<typeof setInterval> | undefined;

  const stopMic = () => {
    mic?.getTracks().forEach((track) => track.stop());
    mic?.release();
    mic = null;
  };
  const measure = async () => {
    const stats = (await pc.getStats()) as Map<string, { type: string; kind?: string; audioLevel?: number }>;
    let most = 0;
    stats.forEach((stat) => {
      if ((stat.type === "media-source" || stat.type === "inbound-rtp") && stat.kind === "audio") most = Math.max(most, stat.audioLevel ?? 0);
    });
    loud = Math.min(1, Math.sqrt(most) * 1.4);
  };

  return {
    connect: async (on, answer) => {
      mic = await mediaDevices.getUserMedia({ audio: true });
      if (over) return stopMic();
      for (const track of mic.getAudioTracks()) pc.addTrack(track, mic);
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "failed") on.lost();
      });
      events.addEventListener("message", ({ data }) => {
        if (typeof data === "string") on.message(data);
      });
      events.addEventListener("close", on.closed);
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.iceGatheringState !== "complete") {
        await new Promise<void>((done) => {
          const enough = setTimeout(done, 4000);
          pc.addEventListener("icegatheringstatechange", () => {
            if (pc.iceGatheringState !== "complete") return;
            clearTimeout(enough);
            done();
          });
        });
      }
      if (over || !pc.localDescription) return;
      const sdp = await answer(pc.localDescription.sdp);
      if (over) return;
      await pc.setRemoteDescription({ type: "answer", sdp });
      meter = setInterval(() => void measure().catch(() => undefined), LEVELS_EVERY_MS);
    },
    send: (data) => {
      if (events.readyState === "open") events.send(data);
    },
    silence: () => {
      stopMic();
      pc.getReceivers().forEach((receiver) => {
        if (receiver.track) receiver.track.enabled = false;
      });
    },
    mute: (on) => mic?.getAudioTracks().forEach((track) => {
      track.enabled = !on;
    }),
    // One loudness, not a spectrum: the middle bar follows it, the outer two less.
    levels: () => [loud, loud * 0.65, loud * 0.5],
    close: () => {
      if (over) return;
      over = true;
      clearInterval(meter);
      stopMic();
      events.close();
      pc.close();
    },
    reason: (error) => {
      const name = (error as { name?: string } | null)?.name;
      if (name === "SecurityError" || name === "NotAllowedError") return "Allow the microphone for Mates in Settings";
      if (name === "NotFoundError") return "No microphone was found";
      return error instanceof ConvexError && typeof error.data === "string" ? error.data : "The call could not start. Try again.";
    },
  };
}
