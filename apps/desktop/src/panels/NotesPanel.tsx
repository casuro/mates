import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "../icons";
import { Button, IconButton } from "../kit";
import { errorText, remember } from "../lib";

export default function NotesPanel({ mateId }: { mateId: string; covered?: boolean }) {
  return <Notes key={mateId} mateId={mateId} />;
}

const WAIT = 700;

/**
 * What the person has written that is not known to be saved, and the notes it was written over. Kept
 * by the window as well, so neither closing the panel nor a save that fails can lose it.
 */
type Draft = { text: string; over: string };
type Aside = { whose: "mine" | "theirs"; text: string };
const asideKey = (id: string) => `notes-aside:${id}`;
const readAside = (id: string): Aside | null => { try { return JSON.parse(remember.get(asideKey(id)) || "null"); } catch { return null; } };
const draftKey = (id: string) => `notes:${id}`;
const drafts = {
  get(id: string): Draft | null {
    try {
      const d = JSON.parse(remember.get(draftKey(id)) || "null") as Draft | null;
      return typeof d?.text === "string" && typeof d.over === "string" ? d : null;
    } catch { return null; }
  },
  set: (id: string, draft: Draft | null) => remember.set(draftKey(id), draft ? JSON.stringify(draft) : ""),
};

function Notes({ mateId }: { mateId: string }) {
  const [text, setText] = useState<string | null>(null);
  // The mate's version, while it and the person's differ and nobody has chosen. Nothing is saved meanwhile.
  const [theirs, setTheirs] = useState<string | null>(null);
  // The version that was not chosen, until it is let go.
  const [aside, setAside] = useState<Aside | null>(() => readAside(mateId));
  const putAside = (a: Aside | null) => { remember.set(asideKey(mateId), a ? JSON.stringify(a) : ""); setAside(a); };
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null), caret = useRef<[number, number] | null>(null);
  // `kept`: what the app has. `wrote`: the person has changed the text since the mate's last version.
  // `sent`: saves on their way, to tell their echo from a change by the mate.
  const now = useRef({ text: "", kept: "", wrote: false, held: false, loaded: false, sent: [] as string[], timer: 0 });

  const put = useCallback((next: string) => {
    const el = area.current;
    if (el && document.activeElement === el) caret.current = [el.selectionStart, el.selectionEnd];
    now.current.text = next;
    setText(next);
  }, []);
  useLayoutEffect(() => {
    if (caret.current) area.current?.setSelectionRange(...caret.current);
    caret.current = null;
  }, [text]);

  const save = useCallback(async () => {
    const n = now.current, next = n.text;
    clearTimeout(n.timer);
    if (!n.loaded || n.held || next === (n.sent.at(-1) ?? n.kept)) return;
    n.sent.push(next);
    try {
      await window.api.saveNotes(mateId, next);
      if (n.sent.includes(next)) { n.sent.splice(0, n.sent.indexOf(next) + 1); n.kept = next; }
      // Read again: the panel may have been closed, and opened anew, since.
      const d = drafts.get(mateId);
      if (d && !n.held) drafts.set(mateId, d.text === next ? null : { text: d.text, over: next });
      setError("");
    } catch (e) {
      const i = n.sent.indexOf(next);
      if (i >= 0) n.sent.splice(i, 1);
      setError(errorText(e));
    }
  }, [mateId]);

  useEffect(() => {
    const n = now.current;
    let gone = false;
    const hold = (other: string) => { clearTimeout(n.timer); n.held = true; setTheirs(other); };
    const load = (first: string) => {
      n.loaded = true; n.kept = first;
      setError("");
      const d = drafts.get(mateId);
      if (!d || d.text === first) { drafts.set(mateId, null); put(first); return; }
      n.wrote = true;
      put(d.text);
      if (d.over === first) void save(); else hold(first);
    };
    const off = window.api.onNotes((id, next) => {
      if (id !== mateId) return;
      if (!n.loaded) { load(next); return; }
      const i = n.sent.indexOf(next);
      if (i >= 0) { n.sent.splice(0, i + 1); n.kept = next; return; }
      const before = n.kept;
      n.kept = next;
      if (next === n.text) { n.held = false; setTheirs(null); drafts.set(mateId, null); return; }
      // Nothing of the person's would go: take it. Otherwise they choose.
      if (!n.held && (!n.wrote || next.includes(n.text.trimEnd()))) { clearTimeout(n.timer); n.wrote = false; drafts.set(mateId, null); put(next); return; }
      if (!n.held) drafts.set(mateId, { text: n.text, over: before });
      hold(next);
    });
    window.api.notes(mateId).then((first) => { if (!n.loaded && !gone) load(first); }, (e) => { if (!n.loaded && !gone) setError(errorText(e)); });
    const leave = () => void save();
    window.addEventListener("pagehide", leave);
    return () => { gone = true; off(); window.removeEventListener("pagehide", leave); leave(); };
  }, [mateId, tries, put, save]);

  const write = (next: string) => {
    const n = now.current;
    n.text = next; n.wrote = true;
    setText(next);
    drafts.set(mateId, { text: next, over: drafts.get(mateId)?.over ?? n.kept });
    clearTimeout(n.timer);
    if (!n.held) n.timer = window.setTimeout(() => void save(), WAIT);
  };
  /** One version becomes the notes; the other stays within reach. */
  const choose = (chosen: string, other: Aside) => {
    const n = now.current;
    n.held = false; n.wrote = other.whose === "theirs";
    setTheirs(null); putAside(other);
    put(chosen);
    drafts.set(mateId, chosen === n.kept ? null : { text: chosen, over: n.kept });
    void save();
    area.current?.focus();
  };

  if (text === null) return error ? <Failed error={error} onRetry={() => { setError(""); setTries((t) => t + 1); }} /> : <div aria-busy />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div aria-live="polite" className="shrink-0">
        {theirs !== null ? (
          <Bar says="The notes changed as you wrote.">
            <Button kind="plain" small onClick={() => choose(text, { whose: "theirs", text: theirs })}>Keep mine</Button>
            <Button small onClick={() => choose(theirs, { whose: "mine", text })}>Load them</Button>
          </Bar>
        ) : aside && (
          <Bar says={aside.whose === "mine" ? "Your text is set aside." : "The others are set aside."}>
            <Button small onClick={() => choose(aside.text, { whose: aside.whose === "mine" ? "theirs" : "mine", text })}>{aside.whose === "mine" ? "Put it back" : "Load them"}</Button>
            <IconButton label="Let it go" className="size-6!" onClick={() => putAside(null)}><X size={15} /></IconButton>
          </Bar>
        )}
      </div>
      {/* The caret says where the keyboard is, as in any document. */}
      <textarea ref={area} aria-label="Notes" placeholder="Write a note" value={text} onChange={(e) => write(e.target.value)} onBlur={() => void save()}
        className="plain-focus block min-h-0 w-full flex-1 resize-none bg-transparent pt-3 pr-4 pb-3 pl-[22px] leading-5" />
      {error && <Failed error={error} onRetry={() => void save()} />}
    </div>
  );
}

const Failed = ({ error, onRetry }: { error: string; onRetry: () => void }) => (
  <div role="alert" className="flex shrink-0 items-start gap-2 py-1.5 pr-2 pl-[22px]">
    <p data-selectable className="min-w-0 flex-1 text-[12px] leading-6 break-words text-destructive">{error}</p>
    <Button kind="quiet" small onClick={onRetry}>Try again</Button>
  </div>
);

const Bar = ({ says, children }: { says: string; children: React.ReactNode }) => (
  <div className="mb-1 flex min-h-9 flex-wrap items-center gap-x-2 bg-muted py-1.5 pr-2 pl-[22px]">
    <p className="flex-1 leading-6 whitespace-nowrap">{says}</p>
    <div className="ml-auto flex gap-1">{children}</div>
  </div>
);
