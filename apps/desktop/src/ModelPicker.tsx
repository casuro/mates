// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc., see THIRD_PARTY_NOTICES.md): its chat's switcher in components/agent
// (AgentPickerAgentRail, AgentLaunchSetupFooter) and native-chat/session/options/controls (NativeChatEffortSlider, NativeChatModelCliUpdatePrompt).
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ServerMark, useSignIn } from "./Account";
import { hostName, isEnded } from "./cloud";
import { Check, ChevronDown, Search, Zap } from "./icons";
import { Button, fieldButton, floating, PlanMark, useAway } from "./kit";
import { AGENTS, attempt, cn, complain } from "./lib";
import { ModelMark } from "./ModelMark";
import { ask, openSettings } from "./panes";
import { trouble } from "./Plan";
import { allows, cloudModel, TOOLS } from "./RunsOn";
import type { AgentModel, Effort, Host, Runs, State } from "./types";

type Choice = Omit<AgentModel, "efforts" | "default"> & { efforts?: Effort[]; pick: Runs; chosen: boolean; /** Its maker's, where the provider has models of many. */ mark?: (size: number) => ReactNode; maker?: string };
/** One logo of the rail, and what it offers. `fix`: why none of it can be picked yet, as the button that mends it. */
type Provider = { id: Runs["on"]; name: string; mark: (size: number) => ReactNode; models: Choice[]; /** What is older is only found by searching: there may be hundreds. */ folded?: boolean; update?: string; empty?: string; fix?: { label: string; go: () => void } };

const MAKERS: Record<string, string> = { openai: "OpenAI", "x-ai": "xAI", "z-ai": "Z.ai", moonshotai: "Moonshot AI", mistralai: "Mistral" };

/** Everything a mate with this host can run on: the server's models, then the tools on this Mac. `value`: what is chosen. */
function providersOf(value: Runs | undefined, host: Host, state: State, sign: ReturnType<typeof useSignIn>, ready?: boolean): Provider[] {
  const { agents, agentModels, cloud } = state, inCloud = value?.on === "cloud" && value.model && cloudModel(value.model, state).id;
  // One the organization has switched off stays in the list while it is what this mate runs on.
  const list = !inCloud || cloud.models.some((m) => m.id === inCloud) ? cloud.models : [...cloud.models, cloudModel(inCloud, state)];
  const all: Provider[] = [
    {
      id: "cloud", name: hostName(state), folded: true, mark: (size) => <ServerMark state={state} size={size} />,
      fix: cloud.account && !isEnded(state) ? undefined : { label: sign.waiting ? "Open the sign-in again" : "Sign in", go: sign.start },
      empty: cloud.link === "offline" ? "Offline" : cloud.link === "ready" ? undefined : "Connecting",
      models: list.map((m) => ({ id: m.id, name: m.name, older: m.id === inCloud ? undefined : m.older, efforts: m.efforts, maker: MAKERS[m.provider] ?? m.provider, mark: (size) => <ModelMark model={m} size={size} />, pick: { on: "cloud", model: m.id }, chosen: m.id === inCloud })),
    },
    ...TOOLS.map((on): Provider => {
      const { models, update } = agentModels[on], here = on === value?.on, { program, install, help } = AGENTS[on], wrong = agents && !agents[on].ok ? trouble(agents[on]).fix : null;
      return {
        id: on, name: program, update, mark: (size) => <PlanMark agent={on} size={size} />,
        fix: !wrong ? undefined : wrong === "signIn" ? { label: "Sign in", go: () => { ask(null); openSettings("plans"); } } : { label: wrong === "install" ? `Get ${program}` : "Help", go: () => void attempt(window.api.openLink(wrong === "install" ? install : help)) },
        // Not read yet, or a tool that does not say: the tool itself, on what it takes by itself.
        models: models.length ? models.map((m) => ({ ...m, pick: { on, model: m.id }, chosen: here && (value.model ? m.id === value.model : !!m.default) })) : [{ id: on, name: AGENTS[on].name, pick: { on }, chosen: here }],
      };
    }),
  ];
  return all.filter((p) => allows(host, p.id) && !(ready && p.fix && p.id !== value?.on));
}

/** The tools write it in full; there is no room for that beside a model. */
const short = (e: Effort) => (e.name === "Medium" ? "Med" : e.name);
const ROW = 36, HEAD = 38, LIST = ROW * 6, WHOLE = LIST + 2 * HEAD + 2;

type Place = { right: number; top?: number; bottom?: number; width: number; list: number };
/** Another model of the same provider keeps the effort and Fast there are, where it has them. */
const kept = (now: Runs | undefined, { pick, efforts, fast }: Choice): Runs => (now?.on !== pick.on ? pick : { ...pick, ...(efforts?.some((e) => e.id === now.effort) && { effort: now.effort }), ...(now.fast && fast && { fast: true }) });

type Props = { value?: Runs; host: Host; state: State; onChange: (to: Runs) => unknown; className?: string };

/** What a mate runs on, how hard it thinks and how fast it is. */
export function ModelPicker({ value, host, state, onChange, className, words, field, ready, sign: given }: Props & { /** In place of the model. */ words?: string; /** In a form. */ field?: boolean; /** Only what can be used now, and what is chosen. */ ready?: boolean; sign?: ReturnType<typeof useSignIn> }) {
  const [at, setAt] = useState<Place | null>(null), box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), own = useSignIn(state), sign = given ?? own;
  const shut = useCallback(() => setAt(null), []);
  useAway(!!at, box, shut);
  const providers = providersOf(value, host, state, sign, ready), provider = providers.find((p) => p.id === value?.on), model = provider?.models.find((m) => m.chosen);
  const name = model?.name ?? (value && (value.on === "cloud" ? hostName(state) : AGENTS[value.on].name)), effort = model?.efforts?.find((e) => e.id === (value?.effort ?? model.effort));
  const show = () => {
    const r = button.current!.getBoundingClientRect(), above = r.top - 12, below = window.innerHeight - r.bottom - 12, up = below < WHOLE && above > below;
    // Never past the button's end in a chat: a live page may lie to the right of it.
    setAt({ right: window.innerWidth - r.right, width: Math.min(416, r.right - 8), ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }), list: Math.max(ROW * 2, Math.min(LIST, (up ? above : below) - 2 * HEAD - 2)) });
  };
  const close = () => { shut(); button.current?.focus(); };
  const label = words ?? (name ? `Model: ${[name, effort?.name, value?.fast && model?.fast && "Fast"].filter(Boolean).join(", ")}` : "Model");
  return (
    <div ref={box} className="flex min-w-0" onKeyDown={(e) => { if (at && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}
      onBlur={(e) => { if (at && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) shut(); }}>
      <button ref={button} type="button" aria-haspopup="dialog" aria-expanded={!!at} aria-label={label} title={label} onClick={() => (at ? shut() : show())}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !at) { e.preventDefault(); show(); } }} className={className}>
        {!words && (model?.mark ?? provider?.mark)?.(field ? 14 : 13)}<span className={cn("truncate", !words && !name && "text-muted-foreground")}>{words ?? name ?? "Model"}</span>
        {!words && effort && <span className="shrink-0 font-normal text-chat-foreground-faint @max-[400px]:hidden">{short(effort)}</span>}
        <ChevronDown size={11} className="shrink-0 text-chat-foreground-faint" />
      </button>
      {at && (
        <div role="dialog" aria-label="Model" style={{ right: at.right, top: at.top, bottom: at.bottom, width: at.width }} className={cn(floating, "flex cursor-default flex-col overflow-hidden text-[13px] leading-5")}>
          <Picker providers={providers} start={(provider ?? providers[0]).id} list={at.list} onDone={close} onPick={(x) => { if (!x.chosen) onChange(kept(value, x)); }} />
          {value && model && !provider?.fix && (!!model.efforts?.length || model.fast) && <Tray key={`${value.on}:${model.id}`} value={value} model={model} onChange={onChange} />}
        </div>
      )}
    </div>
  );
}

/** The same in a form, where it is a field. */
export function ModelField({ value, host, state, onChange }: Props) {
  const sign = useSignIn(state), [joining, setJoining] = useState(false), { account, models } = state.cloud, first = account && !isEnded(state) ? models[0]?.id : undefined;
  // Signed in from here: what was wanted is the cloud, so its first model is picked.
  useEffect(() => { if (joining && first) { setJoining(false); onChange({ on: "cloud", model: first }); } }, [joining, first, onChange]);
  return (
    <ModelPicker value={value} host={host} state={state} onChange={onChange} field sign={{ ...sign, start: () => { setJoining(true); sign.start(); } }} words={joining && sign.waiting ? "Finish in your browser" : undefined}
      className={fieldButton} />
  );
}

function Picker({ providers, start, list, onPick, onDone }: { providers: Provider[]; start: string; list: number; onPick: (x: Choice) => void; onDone: () => void }) {
  const [at, setAt] = useState(start), [sought, setSought] = useState(""), [on, setOn] = useState<string | null>(null), id = useId();
  const field = useRef<HTMLInputElement>(null), rows = useRef<HTMLDivElement>(null), words = sought.trim().toLowerCase();
  const key = (p: Provider, x: Choice) => `${p.id}:${x.id}`;
  // Searching looks through all that can be picked from. What is older stands after the rest, and what needs a newer tool last of all: it cannot be picked.
  const shown = providers.filter((p) => !p.fix && (words || p.id === at)).flatMap((provider) => {
    // By its own name first, then by who makes or offers it.
    const named = provider.models.filter((x) => x.name.toLowerCase().includes(words)), from = provider.models.filter((x) => !named.includes(x) && [provider.name, x.maker ?? ""].some((n) => n.toLowerCase().startsWith(words)));
    const all = [...named, ...from], can = all.filter((x) => !x.needs);
    return all.length ? [{ provider, needs: [...new Set(all.flatMap((x) => x.needs ?? []))].map((v) => ({ v, models: all.filter((x) => x.needs === v) })), first: can.filter((x) => !x.older), older: can.filter((x) => x.older && (words || !provider.folded)) }] : [];
  });
  const open = shown.flatMap(({ provider, first, older }) => [...first, ...older].map((x) => ({ key: key(provider, x), x })));
  const now = open.find((o) => o.key === on) ?? open.find((o) => !words && o.x.chosen) ?? open[0], nowKey = now?.key;
  const here = providers.find((p) => p.id === at), fix = words ? undefined : here?.fix;
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  useEffect(() => { rows.current?.querySelector("[data-on]")?.scrollIntoView({ block: "nearest" }); }, [nowKey, at]);
  const pick = (x: Choice) => { onDone(); onPick(x); }, mend = () => { onDone(); fix?.go(); };
  const go = (to: string) => { setAt(to); setSought(""); setOn(null); };
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const i = open.findIndex((o) => o.key === nowKey), to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : null;
    if (to !== null) { e.preventDefault(); if (open.length) setOn(open[(to + open.length) % open.length].key); }
    else if (e.key === "Enter") { e.preventDefault(); if (now) pick(now.x); else if (fix) mend(); }
  };
  const along = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = providers.findIndex((p) => p.id === at), to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? providers.length - 1 : null;
    if (to !== null) { e.preventDefault(); const next = providers[(to + providers.length) % providers.length].id; go(next); e.currentTarget.querySelector<HTMLElement>(`[data-provider="${next}"]`)?.focus(); }
    else if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey) field.current?.focus(); // what is typed searches
  };
  const row = (provider: Provider, x: Choice, off = false) => {
    const mine = key(provider, x), hot = !off && nowKey === mine, mark = x.mark ?? (words ? provider.mark : undefined);
    return (
      <div key={mine} id={`${id}-${mine}`} role="option" aria-selected={x.chosen} aria-disabled={off || undefined} data-on={hot || undefined} style={{ height: ROW }}
        onMouseDown={(e) => e.preventDefault()} onMouseMove={off || hot ? undefined : () => setOn(mine)} onClick={off ? undefined : () => pick(x)}
        className={cn("flex items-center gap-2 px-2.5 [contain-intrinsic-size:auto_36px] [content-visibility:auto]", off ? "text-muted-foreground/65" : "cursor-pointer text-foreground", hot && "bg-tint/12 dark:bg-tint/14")}>
        {mark && <span className="flex w-4 shrink-0 justify-center">{mark(14)}</span>}
        <span className="min-w-0 flex-1 truncate">{x.name}</span>{words && <span className="shrink-0 text-xs text-muted-foreground">{provider.name}</span>}{x.chosen && <Check size={14} className="shrink-0" />}
      </div>
    );
  };
  return (
    <>
      <div style={{ height: HEAD }} className="flex shrink-0 cursor-text items-center gap-2 border-b border-line px-[11px]" onClick={() => field.current?.focus()}>
        <Search size={14} className="text-muted-foreground" />
        <input ref={field} role="combobox" aria-expanded aria-controls={`${id}-list`} aria-activedescendant={now ? `${id}-${now.key}` : undefined} aria-label="Search all models" placeholder="Search all models…" value={sought} spellCheck={false}
          onChange={(e) => { setSought(e.target.value); setOn(null); }} onKeyDown={keys} className="plain-focus h-full min-w-0 flex-1 bg-transparent placeholder:text-muted-foreground" />
      </div>
      <div className="flex shrink-0" style={{ height: list }}>
        <div role="tablist" aria-label="Providers" aria-orientation="vertical" onKeyDown={along} className="flex w-10 shrink-0 flex-col gap-px overflow-y-auto border-r border-line py-1 [scrollbar-width:none]">
          {providers.map((p) => {
            const open = !words && p.id === at;
            return (
              <button key={p.id} type="button" role="tab" data-provider={p.id} aria-selected={open} aria-label={p.name} title={p.name} tabIndex={p.id === at ? 0 : -1} onMouseDown={(e) => e.preventDefault()} onClick={() => go(p.id)}
                className={cn("plain-focus mx-auto flex size-[30px] shrink-0 items-center justify-center rounded-lg text-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset", open ? "bg-tint/14" : "hover:bg-tint/6")}>
                <span className={cn("transition-opacity", (p.fix || (words && !shown.some((s) => s.provider.id === p.id))) && "opacity-35")}>{p.mark(18)}</span>
              </button>
            );
          })}
        </div>
        {fix ? <div className="flex min-w-0 flex-1 items-center justify-center"><Button kind="quiet" small onClick={mend}>{fix.label}</Button></div> : (
          <div ref={rows} id={`${id}-list`} role="listbox" aria-label="Models" className="min-w-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none]">
            {!shown.length && <p className="px-3 py-6 text-center text-muted-foreground">{(!words && here?.empty) || "Nothing found"}</p>}
            {shown.map(({ provider, first, older }) => (
              <div key={provider.id}>
                {first.map((x) => row(provider, x))}
                {older.length > 0 && <>{!words && <Heading words="Older" />}{older.map((x) => row(provider, x))}</>}
              </div>
            ))}
            {shown.flatMap(({ provider, needs }) => needs.map(({ v, models }) => (
              <div key={`${provider.id}:${v}`}>
                <Heading words={`Requires ${provider.name} ${v}+`}>{provider.update && <CopyIt text={provider.update} />}</Heading>
                {models.map((x) => row(provider, x, true))}
              </div>
            )))}
          </div>
        )}
      </div>
    </>
  );
}

const Heading = ({ words, children }: { words: string; children?: ReactNode }) => <div className="flex min-h-9 items-center justify-between gap-2 px-2.5 text-2xs font-medium text-muted-foreground"><span className="min-w-0 truncate">{words}</span>{children}</div>;

const chip = "inline-flex shrink-0 items-center gap-1.5 rounded-md border border-input text-xs font-medium text-foreground outline-none transition-colors hover:bg-tint/8 focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:border-transparent aria-pressed:bg-primary aria-pressed:text-primary-foreground";
function CopyIt({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1500); return () => clearTimeout(t); }, [done]);
  return <button type="button" title={text} onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true), complain)} className={cn(chip, "h-5 px-1.5")}><span aria-live="polite">{done ? "Copied" : "Copy"}</span></button>;
}

/** How hard the chosen model thinks, and Fast. Shown as picked at once, while it is being kept. */
function Tray({ value, model, onChange }: { value: Runs; model: Choice; onChange: Props["onChange"] }) {
  const [held, setHeld] = useState<{ effort?: string; fast?: boolean }>({}), last = useRef(0), stops = model.efforts ?? [];
  const change = async (to: { effort?: string; fast?: boolean }) => {
    const mine = ++last.current;
    setHeld((h) => ({ ...h, ...to }));
    await onChange({ ...value, ...held, ...to });
    if (mine === last.current) setHeld({});
  };
  const effort = held.effort ?? value.effort ?? model.effort, fast = held.fast ?? !!value.fast;
  return (
    <div style={{ height: HEAD }} className="flex shrink-0 items-center gap-2.5 border-t border-line px-2.5">
      {stops.length > 0 && <EffortSlider stops={stops} value={effort} onChange={(to) => void change({ effort: to })} />}
      {model.fast && <button type="button" aria-pressed={fast} title={model.fast.note} onClick={() => void change({ fast: !fast })} className={cn(chip, "ml-auto h-6 px-2")}><Zap size={12} />Fast</button>}
    </div>
  );
}

const THUMB = 22, STEPS: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1 };
function EffortSlider({ stops, value, onChange }: { stops: Effort[]; value?: string; onChange: (id: string) => void }) {
  const track = useRef<HTMLDivElement>(null), [drag, setDrag] = useState<{ x: number; moved: boolean; f: number; to: number } | null>(null);
  const last = stops.length - 1, part = (i: number) => (last ? i / last : 0), kept = stops.findIndex((s) => s.id === value);
  const index = drag ? drag.to : kept, none = index < 0, f = drag?.moved ? drag.f : part(Math.max(0, index)), name = stops[index] ? short(stops[index]) : "Default"; // none: the tool does not say which it takes
  const point = (x: number) => { const r = track.current!.getBoundingClientRect(), raw = Math.min(1, Math.max(0, (x - r.left - THUMB / 2) / (r.width - THUMB))); return { f: raw, to: Math.round(raw * last) }; };
  const set = (to: number) => { if (to !== kept) onChange(stops[to].id); };
  const glide = cn("pointer-events-none absolute inset-y-0 left-0 w-[calc(100%-22px)]", !drag?.moved && "transition-transform duration-[180ms] ease-[cubic-bezier(.22,.8,.3,1)] motion-reduce:transition-none", none && "invisible"), moved = { transform: `translateX(${f * 100}%)` };
  return (
    <>
      {/* As wide as the widest name, so the track stays where it is. */}
      <span aria-hidden className="relative grid max-w-24 shrink-0 text-xs font-medium">
        {[...stops.map(short), ...(kept < 0 ? ["Default"] : [])].map((n) => <span key={n} className="invisible col-start-1 row-start-1 whitespace-nowrap">{n}</span>)}
        <span className={cn("absolute inset-0 truncate", none && "text-muted-foreground")}>{name}</span>
      </span>
      <div ref={track} role="slider" tabIndex={0} aria-label="Effort" aria-valuemin={0} aria-valuemax={last} aria-valuenow={Math.max(0, index)} aria-valuetext={stops[index]?.name ?? "Default"} className="plain-focus group/effort relative h-7 min-w-0 flex-1 cursor-pointer touch-none select-none"
        onPointerDown={(e) => { if (e.button) return; e.preventDefault(); e.currentTarget.focus({ preventScroll: true }); e.currentTarget.setPointerCapture(e.pointerId); setDrag({ x: e.clientX, moved: false, ...point(e.clientX) }); }}
        onPointerMove={(e) => { if (drag && (drag.moved || Math.abs(e.clientX - drag.x) > 2)) setDrag({ ...drag, moved: true, ...point(e.clientX) }); }}
        onPointerUp={() => { if (drag) { setDrag(null); set(drag.to); } }} onPointerCancel={() => setDrag(null)}
        onKeyDown={(e) => { const to = STEPS[e.key] ? Math.min(last, Math.max(0, kept + STEPS[e.key])) : e.key === "Home" ? 0 : e.key === "End" ? last : null; if (to !== null) { e.preventDefault(); set(to); } }}>
        <span aria-hidden className={cn("absolute inset-x-0 top-1.5 h-4 overflow-hidden rounded-full bg-primary/20 outline-offset-1 outline-ring/50 transition-colors group-hover/effort:bg-primary/28", none && "group-focus-visible/effort:outline-3")}>
          <span className={glide} style={moved}><span className="absolute inset-y-0 right-[calc(100%-11px)] w-[1000%] rounded-full bg-primary" /></span>
        </span>
        {stops.map((s, i) => <span key={s.id} aria-hidden className={cn("absolute top-3 -ml-0.5 size-1 rounded-full transition-colors duration-[180ms]", !none && part(i) <= f + 0.001 ? "bg-primary-foreground/70" : "bg-primary/45")} style={{ left: `calc(${THUMB / 2}px + ${part(i)} * (100% - ${THUMB}px))` }} />)}
        <span aria-hidden className={glide} style={moved}><span className="absolute top-[3px] left-0 size-[22px] rounded-full bg-primary-foreground shadow-sm ring-1 ring-primary/40 outline-offset-1 outline-ring/50 transition-shadow group-hover/effort:ring-primary/65 group-focus-visible/effort:outline-3" /></span>
      </div>
    </>
  );
}
