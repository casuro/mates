// The page scripts/browser-call.ts serves: one button, and what was said.
/// <reference lib="dom" />
import { Room, RoomEvent, Track } from "livekit-client";

const button = document.querySelector<HTMLButtonElement>("#call")!;
const status = document.querySelector<HTMLElement>("#status")!;
const lines = document.querySelector<HTMLOListElement>("#lines")!;
let room: Room | null = null;
/** How long the mate may take to pick up before the call is given up. */
const PICK_UP_MS = 45_000;

function show(id: string, who: string, text: string): void {
  let line = document.getElementById(id);
  if (!line) {
    line = document.createElement("li");
    line.id = id;
    line.append(document.createElement("b"), document.createElement("span"));
    lines.append(line);
  }
  line.querySelector("b")!.textContent = who;
  line.querySelector("span")!.textContent = text;
}

function ended(): void {
  room = null;
  button.textContent = "Call";
  button.className = "";
  button.disabled = false;
  status.textContent = "Call ended";
}

async function call(): Promise<void> {
  lines.replaceChildren();
  status.textContent = "Calling...";
  const response = await fetch("/call", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  if (!response.ok) throw new Error("The call could not be started");
  const { url, token } = (await response.json()) as { url: string; token: string };
  const next = new Room();
  room = next;
  next.on(RoomEvent.TrackSubscribed, (track) => {
    if (track.kind === Track.Kind.Audio) document.body.append(track.attach());
  });
  next.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((element) => element.remove()));
  next.on(RoomEvent.Disconnected, ended);
  // A lost connection ends the call. Joining again after the room has closed
  // opens a new, empty one, and LiveKit sends that any agent in the project
  // that answers unnamed rooms, instead of the mate (2026-12-22).
  next.on(RoomEvent.Reconnecting, () => void next.disconnect());
  // The mate gone is the call over, whoever else might turn up.
  next.on(RoomEvent.ParticipantDisconnected, () => void next.disconnect());
  next.registerTextStreamHandler("lk.transcription", async (reader, { identity }) => {
    const id = reader.info.attributes?.["lk.segment_id"] ?? reader.info.id;
    const who = identity === "browser-caller" ? "You" : "Mate";
    let text = "";
    for await (const chunk of reader) show(id, who, (text += chunk));
  });
  await next.connect(url, token);
  await next.localParticipant.setMicrophoneEnabled(true);
  status.textContent = "Ringing...";
  if (!next.remoteParticipants.size) {
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => reject(new Error("The mate did not pick up. Is the worker running with PHONE_BROWSER_TEST=1?")), PICK_UP_MS);
      next.once(RoomEvent.ParticipantConnected, () => (clearTimeout(late), resolve()));
    });
  }
  status.textContent = "On the call";
  button.textContent = "Hang up";
  button.className = "live";
}

button.addEventListener("click", async () => {
  if (room) {
    await room.disconnect();
    return;
  }
  button.disabled = true;
  try {
    await call();
  } catch (error) {
    await (room as Room | null)?.disconnect();
    ended();
    status.textContent = error instanceof Error ? error.message : String(error);
  }
  button.disabled = false;
});
