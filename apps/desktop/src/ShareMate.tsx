import { useEffect, useId, useState } from "react";
import { ABOUT, ASK, draftOf, emptyEntry, finished, finishedOrNull, PART, PARTS, summaryOf, switched, withEntries, type Draft, type Field, type Part } from "../../web/src/lib/mate-draft";
import { Figure } from "./Avatar";
import { Check, ChevronRight, Link, Ellipsis, Plus, Share, X } from "./icons";
import { Button, Confirm, Dialog, IconButton, iconButton, Menu, Switch, type MenuItem } from "./kit";
import { cn, complain, errorText } from "./lib";
import { ask, open, useAsked } from "./panes";
import { begin } from "./Prompt";
import type { Mate, MateAvatar, MateCopy } from "./types";

/** Opens the dialog, or says why this mate cannot be shared. */
export async function shareMate(mateId: string) {
  try { ask({ what: "share", mateId, copy: await window.api.mateShare.get(mateId) }); } catch (e) { complain(e); }
}

const Face = ({ face, avatar, size, className }: { face: string; avatar: MateAvatar | null; size: number; className: string }) => (
  <span className={cn("block shrink-0 overflow-hidden rounded-[28%]", className)} style={{ width: size, height: size }}><Figure face={face} avatar={avatar} at="standing" /></span>
);
/** The picture that goes along: the mate's own only while the copy says so. */
const faceOf = (mate: Pick<Mate, "face" | "avatar">, { look }: Draft) => ({ face: look.face || mate.face, avatar: look.picture ? mate.avatar ?? null : null });

/** "Link copied", for a moment. */
function useCopied() {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t); }, [copied]);
  return [copied, () => setCopied(true)] as const;
}
const CopyWords = ({ copied }: { copied: boolean }) => <>{copied ? <Check size={12} /> : <Link size={12} />}<span aria-live="polite">{copied ? "Link copied" : "Copy link"}</span></>;

/** Under a reply: the mate made its copy ready. Only the newest one is a card (`open`), since it took the place of the others. */
export function SharePrepared({ mate, open: newest }: { mate: Pick<Mate, "id" | "face" | "avatar">; open: boolean }) {
  const [copy, setCopy] = useState<MateCopy | null>(null), [copied, tell] = useCopied(), [busy, setBusy] = useState(false), { id } = mate, asked = useAsked();
  useEffect(() => {
    if (!newest || asked) return; // read again once the dialog is gone: it may have been changed there
    let here = true;
    // Without it the line below stays, and Share in the menu says what is wrong.
    window.api.mateShare.get(id).then((got) => { if (here) setCopy(got); }, () => {});
    return () => { here = false; };
  }, [id, newest, asked]);
  if (!newest || !copy) return <div className="flex min-h-7 items-center gap-2"><Share size={15} className="shrink-0 text-chat-foreground-faint" /><span className="min-w-0 truncate">Prepared a copy to share</span></div>;
  const draft = draftOf(copy.start);
  const send = async () => { setBusy(true); try { await window.api.mateShare.copy(id, (await window.api.mateShare.get(id)).start); tell(); } catch (e) { complain(e); } setBusy(false); };
  return (
    <div className="w-full max-w-[320px] rounded-[20px] bg-casuro-muted p-3.5 [--surface:var(--casuro-muted)]">
      <div className="flex items-center gap-3">
        <Face {...faceOf(mate, draft)} size={68} className="bg-background" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] leading-5 font-medium text-foreground">{draft.name}</p>
          <p className="line-clamp-2 text-[13px] leading-[18px] [overflow-wrap:anywhere] text-muted-foreground">{draft.description || draft.job}</p>
        </div>
      </div>
      <div className="mt-3.5 flex gap-1.5">
        <Button disabled={busy} onClick={() => void send()} className="rounded-full"><CopyWords copied={copied} /></Button>
        <Button kind="quiet" onClick={() => void shareMate(id)} className="rounded-full">View details</Button>
      </div>
    </div>
  );
}

/** The mate as whoever has the link gets it: its card, and a page for each part of it where it is read and changed. */
export function ShareMate({ mate, copy: given, onClose }: { mate: Mate; copy: MateCopy; onClose: () => void }) {
  const api = window.api.mateShare, [shared, setShared] = useState(given.shared), [draft, setDraft] = useState(() => draftOf(given.start, given.text)), [page, setPage] = useState<Part | "about" | null>(null), [busy, setBusy] = useState(false), [copied, tell] = useCopied(), [stopping, setStopping] = useState(false), [error, setError] = useState("");
  // The text as it is kept: what was changed after it is kept too, when this closes.
  const [kept, setKept] = useState(() => finishedOrNull(draft));
  const leave = async () => {
    const text = finishedOrNull(draft);
    if (text && text !== kept) await api.prepare(mate.id, text).catch(complain);
    onClose();
  };
  const change = (next: Draft) => { setError(""); setDraft(next); };
  const run = async (work: () => Promise<void>) => { if (busy) return; setBusy(true); setError(""); try { await work(); } catch (e) { setError(errorText(e)); } setBusy(false); };
  const askIt = () => run(async () => {
    // The mate goes on from what was changed here.
    if (finished(draft) !== kept) await api.prepare(mate.id, finished(draft));
    onClose(); open({ mateId: mate.id }); begin(mate.id, mate.name, ASK);
  });
  const fresh = draftOf(given.text), menu: MenuItem[] = [
    ...(finishedOrNull(draft) !== finishedOrNull(fresh) ? [{ label: "Start over", onPick: () => change(fresh) }] : []),
    ...(shared ? [{ label: "Stop sharing", danger: true, onPick: () => setStopping(true) }] : []),
  ];
  return (
    <Dialog mute title={`Share ${mate.name}`} form onClose={() => void leave()}>
      {page ? <Page key={page} page={page} draft={draft} onChange={change} onBack={() => setPage(null)} /> : (
        <div className="-mx-5 min-h-0 flex-1 overflow-y-auto px-5 pt-2">
          <div className="flex flex-col items-center text-center">
            <Face {...faceOf(mate, draft)} size={104} className="bg-(--quiet)" />
            <p className="mt-2.5 max-w-full text-[22px] leading-7 font-medium tracking-[-0.01em] text-balance [overflow-wrap:anywhere]">{draft.name || "No name"}</p>
            {draft.description && <p className="mt-0.5 line-clamp-3 max-w-[340px] text-[13px] leading-[18px] text-pretty [overflow-wrap:anywhere] text-muted-foreground">{draft.description}</p>}
          </div>
          <ul className="mt-4 divide-y divide-tint/8 overflow-hidden rounded-2xl bg-(--quiet)">
            <Row title="Job" line={draft.job || "None"} onOpen={() => setPage("about")} />
            {PARTS.map((part) => <Row key={part} title={PART[part].title} line={summaryOf(draft, part)} onOpen={() => setPage(part)} />)}
          </ul>
        </div>
      )}
      {error && <p role="alert" data-selectable className="mt-3 shrink-0 text-[13px] leading-5 [overflow-wrap:anywhere] text-destructive">{error}</p>}
      {!page && (
        <div className="mt-4 flex shrink-0 items-center gap-1.5">
          <Button kind="quiet" disabled={busy} onClick={() => void askIt()} className="min-w-0 shrink rounded-full"><span className="truncate">Ask {mate.name} to change it</span></Button>
          <span className="flex-1" />
          {menu.length > 0 && <Menu label="More" trigger={<Ellipsis size={16} />} className={iconButton} align="right" items={menu} />}
          <Button disabled={busy} onClick={() => void run(async () => { const text = finished(draft); await api.copy(mate.id, text); setKept(text); tell(); setShared(true); })} className="rounded-full"><CopyWords copied={copied} /></Button>
        </div>
      )}
      {stopping && <Confirm title={`Stop sharing ${mate.name}?`} yes="Stop sharing" onClose={() => setStopping(false)} onYes={async () => { await run(async () => { await api.stop(mate.id); setShared(false); }); setStopping(false); }} />}
    </Dialog>
  );
}

const Row = ({ title, line, onOpen }: { title: string; line: string; onOpen: () => void }) => (
  <li>
    <button type="button" onClick={onOpen} className="plain-focus flex w-full items-center gap-3 px-3.5 py-2 text-left text-[13px] leading-[18px] transition-colors hover:bg-tint/5 focus-visible:bg-tint/10">
      <span className="min-w-0 flex-1"><span className="block">{title}</span><span className="block truncate text-muted-foreground">{line}</span></span>
      <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
    </button>
  </li>
);

/** One part: its entries, each to be changed or taken out, and a new one. */
function Page({ page, draft, onChange, onBack }: { page: Part | "about"; draft: Draft; onChange: (draft: Draft) => void; onBack: () => void }) {
  const title = page === "about" ? "Job" : PART[page].title, off = page !== "about" && draft.off.includes(page);
  return (
    <>
      <div className="-ml-1.5 flex h-7 shrink-0 items-center gap-1 pr-9">
        <IconButton data-focus label="Back" onClick={onBack}><ChevronRight size={16} className="rotate-180" /></IconButton>
        <span className="flex-1 truncate text-[15px] leading-5 font-medium">{title}</span>
        {page !== "about" && draft.parts[page].length > 0 && <Switch on={!off} onChange={() => onChange(switched(draft, page))} label={`Share ${title}`} />}
      </div>
      <div inert={off} className={cn("-mx-5 mt-3 h-[440px] min-h-0 overflow-y-auto px-5", off && "opacity-50")}>
        {page === "about" ? <Fields fields={ABOUT} of={draft} onChange={(key, text) => onChange({ ...draft, [key]: text })} /> : <Entries part={page} draft={draft} onChange={onChange} />}
      </div>
    </>
  );
}

function Entries({ part, draft, onChange }: { part: Part; draft: Draft; onChange: (draft: Draft) => void }) {
  const { one, fields } = PART[part], entries = draft.parts[part], put = (next: typeof entries) => onChange(withEntries(draft, part, next));
  const [added, setAdded] = useState(-1);
  return (
    <div className="flex flex-col items-start gap-2">
      {entries.map((entry, i) => (
        <div key={i} className="group relative w-full">
          <Fields fields={fields} of={entry} begun={i === added} onChange={(key, text) => put(entries.map((e, j) => (j === i ? { ...e, [key]: text } : e)))} />
          <IconButton label={`Remove this ${one}`} onClick={() => { setAdded(-1); put(entries.filter((_, j) => j !== i)); }} className="absolute top-1.5 right-1.5"><X size={14} /></IconButton>
        </div>
      ))}
      <Button kind="quiet" onClick={() => { setAdded(entries.length); put([...entries, emptyEntry(part)]); }} className="rounded-full"><Plus size={14} />Add {/^[aeiou]/.test(one) ? "an" : "a"} {one}</Button>
    </div>
  );
}

function Fields({ fields, of, begun, onChange }: { fields: readonly Field[]; of: object; /** Written in at once. */ begun?: boolean; onChange: (key: string, text: string) => void }) {
  const id = useId(), values = of as Record<string, string>, alone = fields.length === 1;
  return (
    <div className="divide-y divide-tint/8 overflow-hidden rounded-xl bg-(--quiet)">
      {fields.map(({ key, label, long, hint }, i) => (
        <div key={key} className={cn("px-3 py-2", i === 0 && "pr-9")}>
          {!alone && <label htmlFor={id + key} className="block text-xs leading-4 text-muted-foreground">{label}</label>}
          <textarea id={id + key} aria-label={alone ? label : undefined} rows={1} value={values[key]} placeholder={hint} autoFocus={begun && i === 0}
            onChange={(e) => onChange(key, long ? e.target.value : e.target.value.replace(/\n+/g, " "))} onKeyDown={(e) => { if (e.key === "Enter" && !long) e.preventDefault(); }}
            className={cn("plain-focus block field-sizing-content w-full resize-none bg-transparent text-[13px] leading-5 text-foreground outline-none placeholder:text-muted-foreground/60", long && "min-h-10")} />
        </div>
      ))}
    </div>
  );
}
