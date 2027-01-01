import { useCallback, useEffect, useMemo, useState } from "react";
import { Image } from "react-native";
import { useAction, useMutation, useQuery } from "convex/react";
import { randomUUID } from "expo-crypto";
import { useAuth } from "@/lib/auth";
import { CloudAuth } from "@/lib/cloud-auth";
import { useConnection } from "@/lib/connection";
import { api, type Doc } from "@/lib/convex";
import { ConvexHere } from "@/lib/convex-provider";
import { CHARACTER_PORTRAITS } from "@/lib/mascot-characters";
import { chatDigest, latestReply, mateLiveStatus, mateVoice, spokenTurn } from "@/lib/mate-chat";
import { useMateConversation } from "@/lib/mate-conversation";
import { mateCharacter } from "@/lib/mate-look";
import { callFailure, mateBusy } from "@/lib/mate-work";
import { SessionProvider, useSession } from "@/lib/session";
import { useVoiceCall } from "@/lib/use-voice-call";
import { readMateLink } from "@/widgets/links";
import { car } from "./native";
import { callScreen, obstacleScreen, type CarMate, type CarObstacle, type CarVoice } from "./screen";

// Mates in the car: one mate at a time, by voice. It runs beside the phone's
// screens, or without them when the phone is locked, and draws nothing itself:
// what the car shows is screen.ts, drawn by modules/car.
//
// A call starts when the person presses Talk or picks a mate, never because
// the car connected: it takes the sound from the radio, and it is paid for. It
// ends as soon as another app is on the car's screen, since Apple lets this one
// listen only while its voice screen shows.

/** How often the mate is told the person is here, as an open chat does (mate/[mateId].tsx). */
const PRESENCE_EVERY_MS = 2 * 60_000;

/** Shows a screen again whenever it changes, and whenever the car comes back. */
function useScreen(voice: CarVoice, visible: boolean) {
  const text = JSON.stringify(voice);
  useEffect(() => {
    if (visible) car?.show(JSON.parse(text) as CarVoice);
  }, [text, visible]);
}

function Obstacle({ is, visible, talk }: { is: CarObstacle; visible: boolean; talk?: () => void }) {
  useScreen(obstacleScreen(is), visible);
  useEffect(() => {
    if (!talk) return;
    const press = car?.addListener("press", talk);
    return () => press?.remove();
  }, [talk]);
  return null;
}

function faceOf(mate: Doc<"mates">): CarMate {
  const portraits = CHARACTER_PORTRAITS[mateCharacter(mate._id, mate.shape)];
  const uri = (which: "neutral" | "laptop") => Image.resolveAssetSource(portraits[which])?.uri;
  return { id: mate._id, name: mate.name, image: uri("neutral"), working: uri("laptop") };
}

function Talking({ mate, several, visible, asked, used }: { mate: Doc<"mates">; several: boolean; visible: boolean; asked: boolean; used(): void }) {
  const conversation = useMateConversation(mate._id, mate.organizationId);
  const openCall = useAction(api.mates.voice.open);
  const markSeen = useMutation(api.mates.index.markOwnerSeen);
  const markLeft = useMutation(api.mates.index.markOwnerLeft);
  const busy = mateBusy(conversation);
  const { sendMessage, stop } = conversation;
  const voice = useVoiceCall(
    mate._id,
    {
      instructions: mateVoice(mate.name, { driving: true }),
      open: (offer) => openCall({ mateId: mate._id, ...offer }),
      before: chatDigest(conversation.messages, mate.name),
      busy,
      step: mateLiveStatus(conversation.messages, mate.name),
      reply: latestReply(conversation.messages),
      failure: callFailure(conversation, busy),
      send: (words) => sendMessage(spokenTurn(words), { idempotencyKey: `phone:${randomUUID()}` }),
      stop,
    },
    true,
  );
  const { state, toggle, mute } = voice;
  const ready = conversation.historyReady;
  const [refused, setRefused] = useState(false);

  const talk = useCallback(() => {
    if (state !== "off") return;
    const allowed = car?.mayListen() ?? false;
    setRefused(!allowed);
    if (allowed) toggle();
  }, [state, toggle]);
  const end = useCallback(() => {
    if (state !== "off") toggle();
  }, [state, toggle]);

  // Picked from the list, or from a widget: as soon as its chat is there, once.
  useEffect(() => {
    if (!ready || !visible || !asked) return;
    used();
    queueMicrotask(talk);
  }, [ready, visible, asked, used, talk]);

  useEffect(() => {
    if (!visible) end();
  }, [visible, end]);
  useEffect(() => {
    const heard = [
      car?.addListener("press", ({ id }) => (id === "talk" ? talk() : id === "mute" ? mute() : end())),
      car?.addListener("list", end),
      car?.addListener("interrupted", end),
    ];
    return () => heard.forEach((one) => one?.remove());
  }, [talk, mute, end]);

  // What the mate says is said aloud here, so the phone needs no notification of it.
  const calling = state !== "off";
  useEffect(() => {
    if (!calling) return;
    const seen = () => void markSeen({ mateId: mate._id }).catch(() => undefined);
    seen();
    const timer = setInterval(seen, PRESENCE_EVERY_MS);
    return () => {
      clearInterval(timer);
      void markLeft({ mateId: mate._id }).catch(() => undefined);
    };
  }, [calling, mate._id, markSeen, markLeft]);

  const face = useMemo(() => faceOf(mate), [mate]);
  useScreen(refused ? obstacleScreen("microphone") : callScreen(face, { state, muted: voice.muted, busy, problem: voice.problem }, several), visible);
  return null;
}

/** The mate asked for, from the list or a widget. `call`: one was asked for with it and has not begun. */
type Picked = { id: string; call: boolean };
type Picking = { visible: boolean; picked: Picked | null; used(): void };

function SignedIn({ visible, picked, used }: Picking) {
  const session = useSession();
  const accountId = session.status === "ready" && session.user.aiConsentAt !== undefined ? session.account._id : null;
  const mates = useQuery(api.mates.index.list, accountId ? { organizationId: accountId } : "skip");

  // Without one asked for, the one last talked to. It stays then: the order changes with every message.
  const [stays, setStays] = useState<string | null>(null);
  const wanted = mates?.find((one) => one._id === picked?.id);
  const mate = wanted ?? mates?.find((one) => one._id === stays) ?? mates?.[0];
  if (mate && mate._id !== stays) setStays(mate._id);
  // One that is not here any more must not start a call with another.
  const asked = wanted !== undefined && picked !== null && picked.call;
  const rows = JSON.stringify((mates ?? []).map(faceOf).map(({ id, name, image }) => ({ id, title: name, image })));
  useEffect(() => {
    if (visible) car?.rows(JSON.parse(rows) as { id: string; title: string; image?: string }[]);
  }, [rows, visible]);

  if (session.status === "loading") return <Obstacle is="starting" visible={visible} />;
  if (!accountId) return <Obstacle is="unfinished" visible={visible} />;
  if (!mates) return <Obstacle is="starting" visible={visible} />;
  if (!mate) return <Obstacle is="no-mates" visible={visible} />;
  return <Talking key={mate._id} mate={mate} several={mates.length > 1} visible={visible} asked={asked} used={used} />;
}

function Place(picking: Picking) {
  const { visible } = picking;
  const { loaded, connection } = useConnection();
  const auth = useAuth();
  if (!loaded || !auth.loaded) return <Obstacle is="starting" visible={visible} />;
  if (connection?.kind === "mac") return <Obstacle is="mac" visible={visible} />;
  if (!connection || !auth.person) return <Obstacle is="signed-out" visible={visible} />;
  // Another place or person is another connection.
  return (
    <ConvexHere key={`${connection.kind === "server" ? connection.key : "cloud"} ${auth.person.id}`}>
      <SessionProvider>
        <SignedIn {...picking} />
      </SessionProvider>
    </ConvexHere>
  );
}

export function CarApp() {
  const [visible, setVisible] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  // Used up once, so that a connection that comes back starts no call.
  const used = useCallback(() => setPicked((was) => was && { ...was, call: false }), []);
  // Asked for nothing until the car is there, and kept for a while after: a
  // glance at the map should not have to connect anew, and the goodbye of a
  // call needs its connection.
  const [near, setNear] = useState(false);
  useEffect(() => {
    const heard = [
      car?.addListener("change", (event) => {
        setVisible(event.visible);
        if (!event.visible) used();
      }),
      car?.addListener("pick", ({ id }) => setPicked({ id, call: true })),
      car?.addListener("open", ({ url }) => {
        const link = readMateLink(url);
        if (link) setPicked({ id: link.mateId, call: link.talk });
      }),
    ];
    car?.hello();
    return () => heard.forEach((one) => one?.remove());
  }, [used]);
  if (visible && !near) setNear(true);
  useEffect(() => {
    if (visible) return;
    const timer = setTimeout(() => setNear(false), 60_000);
    return () => clearTimeout(timer);
  }, [visible]);
  return (
    <>
      <CloudAuth />
      {near ? <Place visible={visible} picked={picked} used={used} /> : null}
    </>
  );
}
