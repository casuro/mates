import { useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Check } from "./icons";
import { Avatar } from "./Avatar";
import { useCan } from "./cloud";
import { areaClass, Button } from "./kit";
import { ago, cn, complain, when } from "./lib";
import { agentWho, WhoMark } from "./projects/WhoMark";
import type { Answer, Mate, Need } from "./types";

// What a yes does, in the words of the button it presses. The first that fits.
const VERBS: [RegExp, string][] = [
  [/\b(delete|erase)\b/i, "Yes, delete"],
  [/\b(remove|discard)\b/i, "Yes, remove"],
  [/\bcancel\b/i, "Yes, cancel it"],
  [/\b(pay|purchase|buy|check ?out|donate)\b/i, "Yes, pay"],
  [/\border\b/i, "Yes, order"],
  [/\b(book|reserve)\b/i, "Yes, book"],
  [/\b(reply|send|email|message)\b/i, "Yes, send"],
  [/\b(post|publish|share|tweet|comment)\b/i, "Yes, post"],
  [/\b(accept|agree|allow)\b/i, "Yes, accept"],
  [/\b(sign up|register|join|subscribe)\b/i, "Yes, sign up"],
  [/\b(save|update)\b/i, "Yes, save"],
  [/\b(submit|apply|confirm)\b/i, "Yes, submit"],
];
/** The name of the button, when the title quotes one. */
const buttonIn = (title: string) => /["\u201c]([^"\u201d]+)["\u201d]/.exec(title)?.[1];
function yesFor(title: string) {
  // Ticking a box, choosing or opening is not doing what its name says.
  if (/^(turn|choose|open)\b/i.test(title)) return "Yes, go ahead";
  // The button's name says more than the words around it.
  for (const text of [buttonIn(title), title]) for (const [words, yes] of VERBS) if (text && words.test(text)) return yes;
  return "Yes, go ahead";
}

/**
 * The title, and the fields still to show. A plain "Send" with one address in its To box says who
 * gets it instead, in full; anything less certain keeps the app's own words and every field.
 */
export function titleOf(need: Need) {
  const fields = need.fields ?? [], to = fields.filter((f) => /^(to|to recipients|cc|bcc)$/i.test(f.label.trim()));
  if (need.kind === "approve" && /^press ["\u201c]send["\u201d]$/i.test(need.title.trim()) && to.length === 1 && /^to/i.test(to[0].label.trim()) && /^[^\s,;<>]+@[^\s,;<>]+$/.test(to[0].value.trim()))
    // Money is sent to an address too: "email" is only said of a mail site.
    return { title: `Send ${MAIL.test(need.site ?? "") ? "email " : ""}to ${to[0].value.trim()}`, fields: fields.filter((f) => f !== to[0]) };
  return { title: need.title, fields };
}

const MAIL = /^(?:[\w-]+\.)*mail\.|^outlook\.|^(?:app\.)?fastmail\./i;

/** Told apart from a short field, which has one row beside its label. */
const isLong = (f: { label: string; value: string }) => f.value.length > 160 || f.value.trim().includes("\n") || MESSAGE.test(f.label.trim());
const MESSAGE = /^(message|message body|body|text)$/i;
const LINE = 20, FOLD = 9;

/** Where a fold at nine lines ends cleanly: after the last line of text, when the ninth ends a paragraph or is blank. 0: inside a paragraph. */
function cleanEnd(el: HTMLElement) {
  const node = el.firstChild!, top = el.getBoundingClientRect().top, range = document.createRange();
  const lineAt = (i: number) => { range.setStart(node, i); range.setEnd(node, i + 1); const r = range.getBoundingClientRect(); return Math.floor((r.top + r.height / 2 - top) / LINE) + 1; };
  let end = 0;
  for (const m of node.textContent!.matchAll(/\S(?:.*\S)?/g)) {
    if (lineAt(m.index) > FOLD) return end;
    end = lineAt(m.index + m[0].length - 1);
    if (end > FOLD) return 0;
  }
  return end;
}

/** Long text is folded at nine lines, and says how much more there is; unfolded it is all there. */
function Whole({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(0), [end, setEnd] = useState(0), [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    // Opened, the card is taller: its buttons stay in sight.
    if (open) { ref.current!.closest("section")?.scrollIntoView({ block: "nearest" }); return; }
    const el = ref.current!, measure = () => {
      const lines = Math.round(el.scrollHeight / LINE), clean = lines > FOLD ? cleanEnd(el) : 0;
      setEnd(clean);
      setMore(Math.max(0, lines - (clean || FOLD)));
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [text, open]);
  return (
    <>
      <div ref={ref} data-selectable className={cn("[overflow-wrap:anywhere] whitespace-pre-wrap", !open && (end ? "overflow-hidden" : "line-clamp-[9]"))} style={!open && end ? { maxHeight: end * LINE } : undefined}>{text}</div>
      {(more > 0 || open) && (
        <div className={cn("bg-(--surface) pt-1", open && "sticky bottom-0")}><button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="block rounded text-[12px] leading-4 font-medium underline decoration-casuro-dark/30 underline-offset-2 hover:decoration-current">
          {open ? "Show less" : `Show all, ${more} more ${more === 1 ? "line" : "lines"}`}
        </button></div>
      )}
    </>
  );
}

// One guard for every card. After an answer, or when cards come or go, what is under the pointer may
// have just changed: a press already on its way was meant for what was there before.
const PAUSE = 600;
let settled = -Infinity, paused = false, timer: ReturnType<typeof setTimeout> | undefined;
const heard = new Set<() => void>();
const setPaused = (on: boolean) => { if (paused !== on) { paused = on; heard.forEach((f) => f()); } };
export const settle = () => { settled = performance.now(); clearTimeout(timer); timer = setTimeout(() => setPaused(false), PAUSE); setPaused(true); };
const tooSoon = () => paused || performance.now() - settled < PAUSE;
const usePaused = () => useSyncExternalStore((f) => { heard.add(f); return () => { heard.delete(f); }; }, () => paused);

/**
 * The buttons that answer. New ones fade up over the pause. Ones already there stay as they are but
 * take no hover, and turn faint only if pressed, until the pause is over: nothing blinks by itself.
 */
function Answers({ className, children }: { className: string; children: ReactNode }) {
  const wait = usePaused(), [early, setEarly] = useState(false);
  if (early && !wait) setEarly(false);
  return (
    <div data-answers onPointerDown={() => { if (wait) setEarly(true); }} onKeyDown={(e) => { if (wait && e.key === " " && e.target instanceof HTMLButtonElement) setEarly(true); }}
      className={cn(className, "transition-opacity duration-300 starting:opacity-40", wait && "[&>button]:pointer-events-none", early && "opacity-40")}>{children}</div>
  );
}

/** The web app's checkbox (components/ui/checkbox.tsx). */
function Checkbox({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <span className="relative size-4 shrink-0">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="block size-4 appearance-none rounded-[4px] border border-casuro-dark/30 bg-transparent checked:border-casuro-dark checked:bg-casuro-dark focus-visible:outline-offset-2" />
      {checked && <Check size={14} className="pointer-events-none absolute top-px left-px text-casuro-dark-foreground" />}
    </span>
  );
}

/** One thing a mate waits for. It never takes the keyboard when it appears. `bare`: without its border, for a pane of its own. */
export function NeedCard({ need, mate, onMate, onBrowser, bare }: { need: Need; mate: Pick<Mate, "id" | "name" | "face" | "avatar">; onMate?: () => void; onBrowser?: () => void; bare?: boolean }) {
  // Not drawn as disabled while it waits: the card is about to go, and would only flash.
  const busy = useRef(false);
  const can = useCan(mate.id), skip = can.agents; // a mate in the cloud waits until its question is answered
  const [text, setText] = useState(""), [always, setAlways] = useState(false);
  useLayoutEffect(() => { settle(); return settle; }, []);
  const answer = async (reply: Answer, words?: string) => {
    if (busy.current || tooSoon()) return;
    busy.current = true;
    settle();
    try { await window.api.answer(need.id, words === undefined ? { answer: reply } : { answer: reply, text: words }); }
    catch (e) { complain(e); busy.current = false; }
  };
  // Space presses a button here; a bare Enter does not, for it may have been meant for a message.
  const keys = (e: KeyboardEvent) => { if (e.key === "Enter" && !e.metaKey && (e.target as HTMLElement).closest("[data-answers]") && e.target instanceof HTMLButtonElement) e.preventDefault(); };
  const press = (reply: Answer, words?: string) => (e: MouseEvent) => { if (e.detail < 2) void answer(reply, words); };

  const { title, fields } = titleOf(need), rest = fields.filter((f) => !isLong(f)), short = need.outside ? [] : rest, long = fields.filter(isLong);
  const said = text.trim();
  return (
    <section aria-label={`${mate.name}: ${title}`} onKeyDown={keys} tabIndex={-1}
      className={cn("plain-focus appear scroll-mb-8 space-y-2 text-[13px] leading-5", !bare && "rounded-xl border border-chat-user-border bg-chat-user-surface p-3 shadow-xs [--quiet-strong:color-mix(in_srgb,var(--tint)_15%,transparent)] [--quiet:color-mix(in_srgb,var(--tint)_9%,transparent)] [--surface:var(--chat-user-surface)]")}>
      {onMate && (
        <div className="flex items-center gap-2 text-[12px] leading-4 text-chat-foreground-faint">
          <button type="button" onClick={onMate} className="flex min-w-0 items-center gap-1.5 rounded transition-colors duration-150 hover:text-casuro-dark"><Avatar face={mate.face} avatar={mate.avatar} size={20} /><span className="truncate">{mate.name}</span></button>
          <span className="shrink-0" title={when(need.at)}>{ago(need.at, Date.now())}</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-[1_1_200px] flex-wrap items-baseline gap-x-2">
          {need.outside && <span className="self-center"><WhoMark who={agentWho(need.outside)} size={18} /></span>}
          <h3 data-selectable className="font-medium [overflow-wrap:anywhere]">{title}</h3>
          {need.site && (need.kind === "approve" && (can.browser || can.computer)
            ? <button type="button" title="See the page" onClick={onBrowser} className="rounded text-left text-[12px] text-chat-foreground-faint underline-offset-2 [overflow-wrap:anywhere] hover:text-casuro-dark hover:underline">{need.site}</button>
            : <span data-selectable className="text-[12px] text-chat-foreground-faint [overflow-wrap:anywhere]">{need.site}</span>)}
        </div>
        {need.kind === "takeover" && (
          <Answers className="ml-auto flex flex-wrap justify-end gap-1 [&>button]:px-2.5">
            <Button kind="plain" onClick={press("no")}>Skip</Button>
            <Button kind="quiet" onClick={onBrowser} onKeyDown={(e) => e.stopPropagation()}>Open computer</Button>
            <Button onClick={press("yes")}>I'm done</Button>
          </Answers>
        )}
      </div>
      {fields.length > 0 && (
        // Only this scrolls, so that the buttons below are never pushed out of sight.
        <div className="-mr-3 max-h-[45vh] space-y-2 overflow-y-auto pr-3">
          {short.length > 0 && (
            <dl className="grid grid-cols-[fit-content(40%)_minmax(0,1fr)] gap-x-3 gap-y-1">
              {short.map((f, i) => (
                <div key={i} className="contents">
                  <dt className="text-[12px] text-chat-foreground-faint [overflow-wrap:anywhere]">{f.label}</dt>
                  <dd data-selectable className="[overflow-wrap:anywhere] whitespace-pre-wrap">{f.value || <span className="text-chat-foreground-faint">Empty</span>}</dd>
                </div>
              ))}
            </dl>
          )}
          {long.map((f, i) => (
            <div key={i}>
              {!(MESSAGE.test(f.label.trim()) && long.length === 1) && <p className="text-[12px] text-chat-foreground-faint">{f.label}</p>}
              {f.value ? <Whole text={f.value} /> : <p className="text-chat-foreground-faint">Empty</p>}
            </div>
          ))}
        </div>
      )}
      {need.outside && rest.map((f) => <p key={f.label} data-selectable className="text-[12px] leading-4 text-chat-foreground-faint [overflow-wrap:anywhere]">{f.label} {f.value.charAt(0).toLowerCase() + f.value.slice(1)}</p>)}
      {need.why && <p data-selectable className="text-[12px] leading-4 text-chat-foreground-faint [overflow-wrap:anywhere] whitespace-pre-wrap">{mate.name} says: {need.why}</p>}

      {need.kind === "question" && need.choices?.length ? (
        <Answers className="flex flex-wrap gap-1">
          {need.choices.map((c) => <Button key={c} kind="quiet" onClick={press("yes", c)} className="h-auto! min-h-7 max-w-full shrink! rounded-md! py-[5px] text-left whitespace-normal!">{c}</Button>)}
          {skip && <Button kind="plain" onClick={press("no")}>Skip</Button>}
        </Answers>
      ) : need.kind === "question" ? (
        <Answers className="flex items-end gap-1">
          <textarea rows={1} aria-label="Your answer" placeholder="Your answer" value={text} onChange={(e) => setText(e.target.value)} className={cn(areaClass, "mr-1 block py-[3px]! field-sizing-content max-h-[162px] min-h-7 min-w-0 flex-1")}
            onKeyDown={(e) => { if (e.key === "Enter" && e.metaKey && !e.repeat && said) { e.preventDefault(); void answer("yes", said); } }} />
          {skip && <Button kind="plain" onClick={press("no")}>Skip</Button>}
          <Button disabled={!said} title="⌘ Return" onClick={press("yes", said)}>Answer</Button>
        </Answers>
      ) : need.kind === "approve" && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {need.always && !need.outside && (
            <label className="flex min-w-0 items-center gap-1.5 text-[12px] leading-4 text-chat-foreground-faint"><Checkbox checked={always} onChange={setAlways} /><span className="[overflow-wrap:anywhere]">{need.always}</span></label>
          )}
          <Answers className="ml-auto flex flex-wrap justify-end gap-1">
            <Button kind="quiet" onClick={press("no")}>{need.outside ? "Don't send" : "No"}</Button>
            {need.outside && need.always && <Button kind="quiet" onClick={press("always")}>Always allow</Button>}
            <Button onClick={press(always && need.always ? "always" : "yes")}>{!need.outside ? yesFor(need.title) : need.always ? "Allow once" : "Send"}</Button>
          </Answers>
        </div>
      )}
    </section>
  );
}
