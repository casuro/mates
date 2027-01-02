// A mate's own avatar, made from words and pictures: first a few to pick from, then the picked one in every state a mate is drawn in.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ServerMark, useSignIn } from "./Account";
import { BlockedButton } from "./BlockedButton";
import { drop, picturesOf, useMaking } from "./avatars";
import { cloudName } from "./cloud";
import { ArrowLeft, ArrowUp, ChevronDown, CircleAlert, Loader, Plus, Refresh, X } from "./icons";
import { Button, Dialog, IconButton, Menu, PlanMark } from "./kit";
import { attempt, cn, complain, errorText } from "./lib";
import type { AvatarMaker as Maker, AvatarReference, AvatarState, MateAvatar, State } from "./types";

const marksOf = (state: State): Record<Maker, ReactNode> => ({ chatgpt: <PlanMark agent="codex" size={14} />, cloud: <ServerMark state={state} size={14} /> });
export const STATES: [AvatarState, string][] = [["standing", "Standing"], ["laptop", "Working"], ["phone", "On a call"]];
const TYPES = ["image/png", "image/jpeg", "image/webp"], MOST = 3, LARGEST = 10 * 1024 * 1024, WORDS = 1000, DRAFTS = 4;
type Reference = AvatarReference & { url: string };
let lastBy: Maker | undefined;

/** A picture, or the place of one that is being made or did not work. */
export function Tile({ url, size, busy, bad }: { url?: string | null; size: number; busy?: boolean; bad?: string }) {
  return (
    <span className="relative flex shrink-0 items-center justify-center overflow-hidden bg-[light-dark(#dce6f1,#4a4a4a)] text-muted-foreground" style={{ width: size, height: size, borderRadius: size * 0.28 }}>
      {url && <img src={url} alt="" draggable={false} className={cn("block size-full object-cover", busy && "opacity-35")} />}
      {busy ? <span role="img" aria-label="Being made" className="absolute flex"><Loader size={18} className="animate-spin" /></span> : bad && !url && <span role="img" aria-label={bad} title={bad} className="flex text-destructive"><CircleAlert size={18} /></span>}
    </span>
  );
}

export function AvatarMaker({ state, onClose, onDone }: { state: State; onClose: () => void; onDone: (avatar: MateAvatar) => void }) {
  const api = window.api.avatars!, { cloud, agents } = state, makerName = (m: Maker) => (m === "cloud" ? cloudName(state) : "ChatGPT");
  const [words, setWords] = useState(""), [references, setReferences] = useState<Reference[]>([]), files = useRef<HTMLInputElement>(null);
  const [makers, setMakers] = useState<Maker[]>(), [picked, setPicked] = useState(lastBy), by = makers?.find((m) => m === picked) ?? makers?.[0];
  const [id, setId] = useState<string>(), making = useMaking(id), [pick, setPick] = useState<number>(), [chosen, setChosen] = useState<number>();
  const [step, setStep] = useState<"drafts" | "states">("drafts"), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string>();

  // Closed without Use, also before the first answer: nothing of it stays.
  const kept = useRef<{ id?: string; by?: Maker; gone?: boolean; urls: string[] }>({ urls: [] });
  useEffect(() => {
    const mine = kept.current;
    return () => { mine.gone = true; if (mine.id) drop(mine.id); mine.urls.forEach((u) => URL.revokeObjectURL(u)); };
  }, []);

  // Which can be used changes as one signs in. With none, this is the way to sign in.
  const sign = useSignIn(state), { start: signIn } = sign, asked = useRef(false), ways = `${cloud.link} ${cloud.account?.workspaceId} ${JSON.stringify(agents?.codex)}`;
  useEffect(() => {
    let here = true;
    window.api.avatars!.makers().then((found) => {
      if (!here) return;
      setMakers(found);
      if (!found.length && !asked.current) { asked.current = true; signIn(); }
    }, complain);
    return () => { here = false; };
    // `signIn` is left out: it is made anew each time it is drawn
  }, [ways]);

  const add = async (list: File[]) => {
    for (const file of list.slice(0, MOST - references.length)) {
      if (!TYPES.includes(file.type)) { complain("Only PNG, JPEG and WebP pictures can be added."); continue; }
      if (file.size > LARGEST) { complain("A picture can be at most 10 MB."); continue; }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (kept.current.gone) return;
      const url = URL.createObjectURL(file);
      kept.current.urls.push(url);
      setReferences((were) => (were.length < MOST ? [...were, { type: file.type as Reference["type"], bytes, url }] : were));
    }
  };

  const tried = async (work: () => Promise<unknown>) => {
    setBusy(true); setProblem(undefined);
    try { await work(); return true; } catch (e) { setProblem(errorText(e)); return false; } finally { setBusy(false); }
  };
  const drafting = making ? making.status === "drafting" || (making.status === "drafted" && !making.drafts.some(Boolean)) : !!id, /* its pictures may still be on their way here */ waits = drafting || (busy && step === "drafts"), ready = !!(words.trim() || references.length) && !!by && !waits;
  const generate = () => {
    if (!ready) return;
    const mine = kept.current, ask = { words: words.trim(), references: references.map(({ type, bytes }) => ({ type, bytes })) };
    setPick(undefined); setChosen(undefined);
    void tried(async () => {
      if (mine.id && mine.by === by) return api.redraft(mine.id, ask);
      if (mine.id) { drop(mine.id); mine.id = undefined; setId(undefined); }
      const made = await api.start({ ...ask, by });
      if (mine.gone) return drop(made);
      mine.id = made; mine.by = by; setId(made);
    });
  };
  const drafts = making?.drafts ?? [], first = drafts.findIndex(Boolean), on = pick !== undefined && drafts[pick] ? pick : first;
  const next = async () => {
    setStep("states");
    if (on !== chosen && (await tried(() => api.choose(id!, on)))) setChosen(on);
  };

  const wrong = problem ?? making?.error ?? (step === "states" ? STATES.map(([at]) => making?.states[at]).find((s) => s?.status === "failed")?.error : undefined);
  const broke = by === "cloud" && cloud.account?.blocked;
  const said = wrong && !busy && !drafting && (
    <div role="alert" className="mt-3 flex shrink-0 items-center gap-2 text-[13px] leading-5 text-destructive">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{broke || wrong}</span>
      {broke && window.api.settings && <BlockedButton account={cloud.account!} server={cloud.server} />}
    </div>
  );

  if (step === "states") {
    const avatar = making && chosen === on ? picturesOf(making) : null;
    return (
      <Dialog title="Avatar" form over onClose={onClose}>
        <div className="grid shrink-0 grid-cols-3 gap-3 pt-1">
          {STATES.map(([at, label]) => {
            const it = chosen === on ? making?.states[at] : undefined, wait = it ? it.status === "making" : busy && at !== "standing";
            return (
              <div key={at} role="group" aria-label={label} className="min-w-0">
                <Tile size={138} url={it?.url ?? (at === "standing" && it?.status !== "failed" ? drafts[on] : null)} busy={wait} bad={it?.status === "failed" ? it.error ?? "Could not be made" : undefined} />
                <div className="mt-1.5 flex h-6 items-center justify-between gap-1 pl-1">
                  <span className="truncate text-[13px]">{label}</span>
                  {it && !wait && <IconButton label={`Make ${label} again`} onClick={() => void tried(() => api.again(id!, at))}><Refresh size={14} /></IconButton>}
                </div>
              </div>
            );
          })}
        </div>
        {said}
        <div className="mt-4 flex shrink-0 items-center justify-between">
          <Button kind="plain" className="-ml-2.5 h-8" onClick={() => { setProblem(undefined); setStep("drafts"); }}><ArrowLeft size={14} />Back</Button>
          {chosen !== on && !busy ? <Button className="h-8 px-3" onClick={() => void next()}>Try again</Button>
            : <Button className="h-8 px-3" disabled={!avatar} onClick={() => { kept.current.id = undefined; onDone(avatar!); }}>Use</Button>}
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Avatar" form over onClose={onClose}>
      {(waits || first >= 0) && (
        <div role="group" aria-label="Results" className="mb-4 grid shrink-0 grid-cols-4 gap-2.5 pt-1">
          {Array.from({ length: waits ? DRAFTS : drafts.length }, (_, i) => {
            const url = busy && !drafting ? null : drafts[i];
            return (url || waits) && (
              <button key={i} type="button" aria-label={`Result ${i + 1}`} aria-pressed={!waits && i === on} disabled={waits} onClick={() => setPick(i)}
                className={cn("plain-focus w-fit rounded-[30px] p-[3px] focus-visible:ring-2 focus-visible:ring-casuro-blue", !waits && (i === on ? "ring-2 ring-foreground" : "hover:ring-2 hover:ring-tint/20"))}><Tile url={url} size={96} busy={!url} /></button>
            );
          })}
        </div>
      )}
      <div className="min-h-0 rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 text-[13px] leading-5 shadow-xs">
        {references.length > 0 && (
          <div className="flex gap-2.5 px-1.5 pt-1.5 pb-1">
            {references.map((r) => (
              <span key={r.url} className="relative">
                <span className="block size-12 overflow-hidden rounded-lg bg-[light-dark(#dce6f1,#4a4a4a)]"><img src={r.url} alt="Your picture" draggable={false} className="size-full object-cover" /></span>
                <button type="button" aria-label="Remove picture" title="Remove" onClick={() => setReferences((were) => were.filter((x) => x !== r))} className="absolute -top-1.5 -right-1.5 flex size-[18px] items-center justify-center rounded-full border border-floating-border bg-popover text-muted-foreground hover:text-foreground"><X size={11} /></button>
              </span>
            ))}
          </div>
        )}
        <textarea data-focus aria-label="What it looks like" placeholder="What it looks like" rows={first >= 0 || waits ? 2 : 3} maxLength={WORDS} value={words} onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); generate(); } }}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void add([...e.clipboardData.files]); } }}
          className="plain-focus block max-h-40 w-full resize-none bg-transparent px-2 py-1 text-chat-foreground-strong placeholder:text-chat-hint" />
        <div className="flex items-center justify-between gap-2 pt-0.5 text-chat-foreground-faint">
          <button type="button" aria-label="Add a picture" title="Add a picture" disabled={references.length >= MOST} onClick={() => files.current!.click()} className="flex size-[30px] items-center justify-center rounded-md transition-colors hover:bg-tint/8 disabled:pointer-events-none disabled:opacity-40"><Plus size={16} /></button>
          <input ref={files} type="file" hidden multiple accept={TYPES.join()} onChange={(e) => { void add([...e.target.files!]); e.target.value = ""; }} />
          <div className="flex items-center gap-1.5">
            {makers && !makers.length && <Button kind="quiet" small disabled={sign.waiting} onClick={signIn}>{sign.waiting ? "Finish in your browser" : "Sign in"}</Button>}
            {makers && makers.length > 1 && by && (
              <Menu label={`Made by: ${makerName(by)}`} align="right" className="inline-flex h-[30px] items-center gap-1.5 rounded-md px-2 font-medium text-foreground outline-none hover:bg-tint/8 focus-visible:ring-2 focus-visible:ring-ring/50 aria-expanded:bg-tint/8"
                trigger={<>{marksOf(state)[by]}{makerName(by)}<ChevronDown size={11} className="text-chat-foreground-faint" /></>}
                items={makers.map((m) => ({ label: makerName(m), icon: marksOf(state)[m], checked: m === by, onPick: () => { lastBy = m; setPicked(m); } }))} />
            )}
            <button type="button" aria-label="Generate" title="Generate" disabled={!ready} onClick={generate} className="flex size-[30px] items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-tint/15 disabled:text-chat-foreground-faint"><ArrowUp size={16} /></button>
          </div>
        </div>
      </div>
      {said}
      {first >= 0 && !waits && <div className="mt-4 flex shrink-0 justify-end"><Button className="h-8 px-3" onClick={() => void next()}>Next</Button></div>}
    </Dialog>
  );
}
