// The dialog's layout is ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/bots/create. See THIRD_PARTY_NOTICES.md.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useSignIn } from "./Account";
import { Avatar } from "./Avatar";
import { AvatarMaker } from "./AvatarMaker";
import { AvatarUpload } from "./AvatarUpload";
import { DEFAULT_VOICE, voiceOf, VOICES } from "../../web/src/lib/mate-chat/voices";
import { drop, useNewest } from "./avatars";
import { anyFace, CHARACTERS, readFace } from "./faces";
import { ChevronDown, Cloud, Dynamic, Laptop, LayoutTemplate, Pencil, Server, Sound, Sparkles, Upload, type Icon } from "./icons";
import { areaClass, Button, fieldButton, Keys, Menu } from "./kit";
import { attempt, cn, complain } from "./lib";
import { ModelField } from "./ModelPicker";
import { ask, openSettings } from "./panes";
import { useStill } from "./panels/ended";
import { allows, changeTo, hostReady, isIn, keepRuns, placeName, runsOf, useLastRuns } from "./RunsOn";
import { VoiceSample } from "./VoiceSample";
import type { Host, Mate, MateAvatar, Runs, State, Template } from "./types";

type Draft = { name: string; job: string; face: string; avatar: MateAvatar | null; voice: string };
const filled = (d: Draft) => d.name.trim() !== "" && d.job.trim() !== "";
const trimmed = ({ avatar: _, ...d }: Draft) => ({ ...d, name: d.name.trim(), job: d.job.trim() });

/** One of the characters, or an avatar of its own. The own one stays there to go back to. */
export function FacePicker({ state, draft, set, own, onMade, size = 64 }: { size?: number; state: State; draft: Draft; set: (d: Draft) => void; own: MateAvatar | null; onMade: (avatar: MateAvatar) => void }) {
  const { face } = draft, avatar = useNewest(draft.avatar), mine = useNewest(own), now = readFace(face), [making, setMaking] = useState<"words" | "pictures">();
  const ends = { onClose: () => setMaking(undefined), onDone: (made: MateAvatar) => { onMade(made); set({ ...draft, avatar: made }); setMaking(undefined); } };
  return (
    <>
      <Menu label="Face" as="tiles" className="group relative block rounded-[28%] focus-visible:outline-offset-2"
        trigger={<>
          <Avatar face={face} avatar={avatar} size={size} />
          <span className="absolute -right-1.5 -bottom-1.5 flex size-6 items-center justify-center rounded-full border border-floating-border bg-popover text-muted-foreground transition-colors group-hover:text-foreground group-aria-expanded:text-foreground"><Pencil size={12} /></span>
        </>}
        items={[
          ...(mine ? [{ label: "Its own", icon: <Avatar face={face} avatar={mine} size={40} />, checked: !!avatar, onPick: () => set({ ...draft, avatar: mine }) }] : []),
          ...Object.entries(CHARACTERS).map(([id, c]) => ({ label: c.label, icon: <Avatar face={id} size={40} />, checked: !avatar && id === now, onPick: () => set({ ...draft, face: id, avatar: null }) })),
        ]}
        foot={window.api.avatars && [{ label: "Generate", icon: <Sparkles size={14} />, onPick: () => setMaking("words") }, { label: "Upload", icon: <Upload size={14} />, onPick: () => setMaking("pictures") }]} />
      {making === "words" && <AvatarMaker state={state} {...ends} />}
      {making === "pictures" && <AvatarUpload {...ends} />}
    </>
  );
}

const HOSTS: Record<Host, Icon> = { dynamic: Dynamic, mac: Laptop, cloud: Cloud };
/** Where it runs. One with nothing ready to run on leads to where that is put right. */
export function HostField({ value, state, onChange, ready = hostReady }: { value: Host; state: State; onChange: (to: Host) => void; ready?: typeof hostReady }) {
  const sign = useSignIn(state), [joining, setJoining] = useState(false), inside = isIn(state);
  // Signed in from here: this is what was wanted.
  useEffect(() => { if (joining && inside) { setJoining(false); onChange("cloud"); } }, [joining, inside, onChange]);
  const iconOf = (host: Host) => (host === "cloud" && state.cloud.server?.own ? Server : HOSTS[host]);
  const nameOf = (host: Host) => (host === "dynamic" ? "Dynamic" : placeName(state, host)), waiting = joining && sign.waiting, I = iconOf(waiting ? "cloud" : value), name = waiting ? "Finish in your browser" : nameOf(value);
  const pick = (host: Host) => {
    if (ready(state, host)) { setJoining(false); if (host !== value) onChange(host); }
    else if (host === "cloud") { setJoining(true); sign.start(); }
    else { ask(null); openSettings("plans"); }
  };
  return (
    <Menu label={`Host: ${name}`} as="field" className={fieldButton}
      trigger={<><I size={14} /><span className="truncate">{name}</span><ChevronDown size={11} className="text-chat-foreground-faint" /></>}
      items={(Object.keys(HOSTS) as Host[]).map((host) => { const I = iconOf(host); return { label: nameOf(host), icon: <I size={14} />, checked: host === value, note: ready(state, host) ? undefined : host === "mac" ? "Set up" : "Sign in", onPick: () => pick(host) }; })} />
  );
}

const ENGLISH = ["American", "Southern US", "British", "Irish", "Australian", "Indian", "Filipino"];
const nameOf = (voice: string) => VOICES.find((v) => v.id === voice)!.name;
/** Its voice on a call. */
function VoiceField({ value, onChange }: { value: string; onChange: (to: string) => void }) {
  const name = nameOf(value);
  return (
    <Menu label={`Voice: ${name}`} as="field" className={fieldButton} trigger={<><Sound size={14} /><span className="truncate">{name}</span><ChevronDown size={11} className="text-chat-foreground-faint" /></>}
      items={VOICES.flatMap(({ id, name, accent }, i) => {
        const english = ENGLISH.includes(accent), item = { label: name, note: english ? accent : undefined, checked: id === value, side: <VoiceSample voice={id} place="list" name={name} />, onPick: () => onChange(id) };
        return english || VOICES[i - 1].accent === accent ? [item] : [{ heading: accent }, item];
      })} />
  );
}

/** The name has no box: its caret is its focus sign, and it gets an outline while Tab moves the focus. */
const byKeys = {
  onKeyDown: (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.target as Element).closest("dialog") !== e.currentTarget.closest("dialog")) return; // the avatar's window, opened from this one
    if (e.key === "Tab") e.currentTarget.setAttribute("data-keyboard-nav", "");
    // Not from an open list: there it means the row.
    if (e.key === "Enter" && e.metaKey && !e.repeat && !e.defaultPrevented && !(e.target as Element).closest("[role=menu], [role=dialog]")) { e.preventDefault(); e.currentTarget.requestSubmit(); }
  },
  onPointerDown: (e: PointerEvent<HTMLFormElement>) => e.currentTarget.removeAttribute("data-keyboard-nav"),
};
const formClass = "flex min-h-0 flex-col gap-4 pt-1";

/** The model shown stays with another host that allows it. */
type FieldsProps = { own: MateAvatar | null; onMade: (avatar: MateAvatar) => void; state: State; draft: Draft; set: (d: Draft) => void; host: Host; setHost: (to: Host) => void; runs?: Runs; setRuns: (to: Runs) => void; focus?: boolean };
/** Only the job gives way and scrolls. */
function Fields({ own, onMade, state, draft, set, host, setHost, runs, setRuns, focus }: FieldsProps) {
  return (
    <>
      <div className="flex min-h-0 flex-col gap-3">
        <div className="flex shrink-0 items-center gap-3">
          <FacePicker state={state} draft={draft} set={set} own={own} onMade={onMade} />
          <input data-focus={focus || undefined} aria-label="Name" placeholder="Name" autoComplete="off" spellCheck={false} value={draft.name} maxLength={40} onChange={(e) => set({ ...draft, name: e.target.value })}
            className="plain-focus min-w-0 flex-1 truncate rounded-sm bg-transparent text-xl leading-[26px] font-medium tracking-[-0.018em] in-data-keyboard-nav:focus-visible:outline-2 in-data-keyboard-nav:focus-visible:outline-casuro-blue" />
        </div>
        <textarea aria-label="Job" placeholder="Who it is and what it does" rows={5} value={draft.job} maxLength={4000} onChange={(e) => set({ ...draft, job: e.target.value })} className={cn(areaClass, "field-sizing-content max-h-[198px] min-h-[118px] px-3! py-2! leading-5")} />
      </div>
      <div className="@container grid shrink-0 grid-cols-2 gap-x-2 gap-y-1.5">
        <span className="text-xs text-muted-foreground">Host</span><span className="text-xs text-muted-foreground">Model</span>
        <HostField value={host} state={state} onChange={setHost} />
        <ModelField value={runs} host={host} state={state} onChange={setRuns} />
        <span className="col-span-2 mt-1 text-xs text-muted-foreground">Voice</span>
        <div className="col-span-2 flex items-center gap-1 [&>:first-child]:flex-1"><VoiceField value={draft.voice} onChange={(voice) => set({ ...draft, voice })} /><VoiceSample voice={draft.voice} place="field" name={nameOf(draft.voice)} className="size-8" /></div>
      </div>
    </>
  );
}

const BLANK = "blank";
/** What was begun, until it is made: closing the dialog loses nothing. What was changed stays with the ready-made mate it was changed on. */
type Begun = { chosen: string; host: Host; drafts: Record<string, Draft>; /** The avatars made for it, newest last. */ made: MateAvatar[] };
const NOTHING: Begun = { chosen: BLANK, host: "dynamic", drafts: {}, made: [] };
let begun = NOTHING;
/** The next one begins without a ready-made one. What was written stays with the one it was for. */
export const startBlank = () => { begun = { ...begun, chosen: BLANK }; };

/** What is behind the form of a new mate: the dialog's (NewMate), and the first start's (first/FirstMate.tsx). */
export function useNewMate(state: State, first?: string) {
  const [templates, setTemplates] = useState<Template[]>([]), [now, setNow] = useState(() => (begun = first ? { ...begun, chosen: first } : begun)), { chosen, drafts, made } = now;
  const host = hostReady(state, now.host) ? now.host : "dynamic"; // signed out since it was picked
  const [busy, setBusy] = useState(false), [picked, setPicked] = useState<Runs>(), last = useLastRuns(state, host), runs = picked && allows(host, picked.on) ? picked : last;
  const [face] = useState(() => anyFace(state.mates.map((m) => m.face)));
  const keep = (next: Partial<Begun>) => { begun = { ...begun, ...next }; setNow(begun); };
  useEffect(() => { window.api.templates().then(setTemplates, complain); }, []);
  const template = templates.find((t) => t.id === chosen);
  const plain = (t?: Template): Draft => ({ name: t?.name ?? "", job: t?.job ?? "", face: t?.face ?? face, avatar: null, voice: DEFAULT_VOICE });
  const draft = drafts[chosen] ?? plain(template), ready = filled(draft) && !!runs && !busy;
  /** Its id once it is made. Null: there is not all it takes. */
  const make = async (): Promise<string | null> => {
    if (!ready) return null;
    setBusy(true);
    const { on, ...how } = runs, mate = { ...trimmed(draft), ...(draft.avatar && { avatar: draft.avatar.id }), template: template?.id, host };
    try { const id = await window.api.create(on === "cloud" ? { ...mate, home: "cloud", model: how.model, effort: how.effort } : { ...mate, home: "mac", agent: on, ...how }); begun = NOTHING; for (const a of made) if (a.id !== draft.avatar?.id) drop(a.id); return id; }
    catch (e) { setBusy(false); throw e; }
  };
  return {
    templates, template, draft, ready, make, host, runs, own: made.at(-1) ?? null,
    set: (d: Draft) => keep({ drafts: { ...drafts, [chosen]: d } }),
    onMade: (a: MateAvatar) => keep({ made: [...made, a] }),
    setHost: (to: Host) => { keep({ host: to }); setPicked(runs); },
    setRuns: (to: Runs) => { setPicked(to); keepRuns(to); },
    /** Another ready-made one, or none with the chosen one again. */
    pick: (t: Template) => keep({ chosen: t.id === chosen ? BLANK : t.id }),
    /** The same, and a name or a face of the person's own goes along. */
    startAt: (t: Template) => {
      const to = t.id === chosen ? undefined : t, was = plain(template), id = to?.id ?? BLANK;
      keep({ chosen: id, drafts: { ...drafts, [id]: { ...(drafts[id] ?? plain(to)), ...(draft.name.trim() && draft.name !== was.name && { name: draft.name }), ...((draft.avatar || draft.face !== was.face) && { face: draft.face, avatar: draft.avatar }) } } });
    },
  };
}

export function NewMate({ state, template: first, onMade }: { state: State; /** The ready-made one to begin with. */ template?: string; onMade: (id: string) => void }) {
  const { templates, template, ready, make, pick, startAt: _, ...fields } = useNewMate(state, first);
  return (
    <form className={formClass} {...byKeys} onSubmit={(e) => { e.preventDefault(); make().then((id) => { if (id) onMade(id); }, complain); }}>
      <Fields {...fields} state={state} focus />
      <div className="flex shrink-0 justify-end gap-2">
        <Menu label="Template" className={plainButton} trigger={<><LayoutTemplate size={14} />Template</>}
          items={templates.map((t) => ({ label: t.name, icon: <Avatar face={t.face} size={16} />, checked: t.id === template?.id, onPick: () => pick(t) }))} />
        <Button type="submit" disabled={!ready} className="h-8 px-3">Create<Keys /></Button>
      </div>
    </form>
  );
}
const plainButton = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium text-foreground outline-none transition-colors hover:bg-tint/8 focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:bg-tint/8";

export function EditMate({ state, mate, onDone, onRemove }: { state: State; mate: Mate; onDone: () => void; onRemove: () => void }) {
  const [draft, setDraft] = useState<Draft>({ name: mate.name, job: mate.job, face: mate.face, avatar: mate.avatar ?? null, voice: voiceOf(mate.voice) }), [host, setHost] = useState(mate.host), [picked, setPicked] = useState(() => runsOf(mate));
  const [busy, setBusy] = useState(false), last = useLastRuns(state, host), runs = allows(host, picked.on) ? picked : last;
  const still = useStill(mate.home), ready = filled(draft) && !!runs && !busy && !still;
  // What was made here and is not saved goes with the window.
  const [own, setOwn] = useState(mate.avatar ?? null), unsaved = useRef(new Set<string>());
  useEffect(() => { const ids = unsaved.current; return () => ids.forEach(drop); }, []);
  return (
    <form className={formClass} {...byKeys} onSubmit={async (e) => {
      e.preventDefault();
      if (!ready) return;
      setBusy(true);
      const avatar = draft.avatar?.id ?? null, { voice, ...rest } = trimmed(draft);
      if (await attempt(window.api.update(mate.id, { ...rest, ...(voice !== voiceOf(mate.voice) && { voice }), ...((avatar !== (mate.avatar?.id ?? null) || draft.face !== mate.face) && { avatar }), ...(host !== mate.host && { host }), ...changeTo(mate, runs) }))) { if (avatar) unsaved.current.delete(avatar); onDone(); } else setBusy(false);
    }}>
      <Fields own={own} onMade={(a) => { unsaved.current.add(a.id); setOwn(a); }} state={state} draft={draft} set={setDraft} host={host} setHost={(to) => { setHost(to); if (runs) setPicked(runs); }} runs={runs} setRuns={setPicked} />
      <div className="flex shrink-0 items-center justify-between">
        {still ? <span /> : <Button kind="plain" className="-ml-2.5 h-8 text-destructive! hover:bg-destructive/10!" onClick={onRemove}>Remove</Button>}
        <Button type="submit" disabled={!ready} className="h-8 px-3">Save<Keys /></Button>
      </div>
    </form>
  );
}
