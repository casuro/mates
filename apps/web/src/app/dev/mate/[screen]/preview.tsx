"use client";

import { useState } from "react";
import { DotsThree } from "@phosphor-icons/react/ssr";
import { AddMateView } from "@/components/mates/add-mate";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { AllowMateBar } from "@/components/mates/allow-mate";
import { MateAvatar } from "@/components/mates/mate-avatar";
import { RoutineList } from "@/components/mates/mate-routines";
import { ShareMateDialog, type MateDraft } from "@/components/mates/share-mate";
import { jobOf, readMateFile, sayWhen } from "@/lib/mate-file";
import { ShareCardFace } from "@/components/mates/share-chat-card";
import { FILE as ANIMAL_FILE, OWN, OWN_FILE } from "./file";
import type { Screen } from "./screens";

const MATE = readMateFile(ANIMAL_FILE);
const wait = () => new Promise<void>((done) => setTimeout(done, 300));

export function MatePreview({ screen: asked }: { screen: Screen }) {
  // "...-own": with a picture of its own.
  const own = asked.endsWith("-own"), screen = asked.replace(/-own$/, ""), FILE = own ? OWN_FILE : ANIMAL_FILE, avatar = own ? OWN : null;
  const [locked, setLocked] = useState(screen === "locked" || screen === "allow");
  const [open, setOpen] = useState(screen === "allow");
  const [sharing, setSharing] = useState(screen === "share" || screen === "share-first");
  const [paused, setPaused] = useState(true);
  const [draft, setDraft] = useState<MateDraft>({ text: FILE, prepared: screen === "prepared", now: screen === "prepared" ? FILE.slice(0, FILE.indexOf("## Lessons")) : FILE, avatar, shared: screen === "share" ? { token: "stand-in", text: FILE } : null });
  const publish = async (text: string) => {
    await wait();
    readMateFile(text); // refuses what the server does
    setDraft((was) => ({ ...was, text: was.now, prepared: false, shared: { token: "stand-in", text } }));
    return "https://mates.acme.com/mate/stand-in";
  };
  if (screen === "add" || screen === "changed") return <AddMateView shape="koala" picture={avatar?.standing ?? null} token="stand-in" name="Nova" state={screen === "add" ? "asking" : "changed"} error="" onAdd={() => {}} />;
  if (screen === "routines")
    return (
      <div className="mx-auto max-w-sm p-4">
        <RoutineList
          routines={MATE.routines.map(({ name, task }, i) => ({
            _id: `r${i}` as Id<"mateRoutines">, title: name, prompt: task, status: paused || i ? "paused" : "active", nextRunAt: 1_800_000_000_000,
            schedule: { kind: "daily", hour: 8 + i * 10, minute: i * 30, timezone: "UTC", on: i ? "weekday" : "monday" },
          }))}
          onToggle={() => setPaused(!paused)}
          onRemove={() => {}}
        />
      </div>
    );
  return (
    <div className="flex h-[100dvh] flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 px-4">
        <MateAvatar name="Nova" shape="koala" avatar={avatar} size={20} />
        <span className="text-sm text-casuro-dark">Nova</span>
        <DotsThree weight="bold" className="size-5 text-casuro-dark/60" />
      </header>
      {locked && <AllowMateBar
          name="Nova"
          shape="koala"
          avatar={avatar}
          open={open}
          onOpenChange={setOpen}
          given={{ job: jobOf(MATE), routines: MATE.routines.map(({ name, when, task }) => ({ name, when: sayWhen(when), task })), lessons: MATE.lessons }}
          onAllow={async () => (await wait(), setLocked(false))} />}
      {screen === "prepared" && (
        <div className="mx-auto w-full max-w-2xl px-4 pt-8 text-[14px] leading-6 text-casuro-dark">
          <p>Your copy is ready: the statistics lesson and the booking page are in it, and Anna is not. Look it over, then press Copy link.</p>
          <ShareCardFace draft={draft} onCopy={publish} onShare={() => setSharing(true)} />
        </div>
      )}
      <ShareMateDialog
        open={sharing}
        onOpenChange={setSharing}
        name="Nova"
        draft={draft}
        onPublish={publish}
        onPrepare={async (text) => (await wait(), setDraft((was) => ({ ...was, text, prepared: true })))}
        onAsk={() => {}}
        onStop={async () => (await wait(), setDraft((was) => ({ ...was, shared: null })))}
      />
    </div>
  );
}
