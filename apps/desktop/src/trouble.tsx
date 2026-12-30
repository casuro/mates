import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { areaClass, Button, Dialog, Keys } from "./kit";
import { cn, complain, errorText } from "./lib";

// When something broke (electron/trouble.cjs keeps the log): a screen in place of an empty window, and "Report a Problem..."
// of the Help menu. Both work without the rest of the app.

const said = (e: unknown) => (e instanceof Error ? { name: e.name, message: e.message, stack: e.stack } : { name: "Error", message: String(e) });
const tell = (e: unknown) => void window.api.trouble?.tell(said(e)).catch(() => {});

/** Errors nobody caught in this page. */
export function watchPage() {
  window.addEventListener("error", (e) => { if (e.error) tell(e.error); });
  window.addEventListener("unhandledrejection", (e) => tell(e.reason));
}

const listeners = new Set<() => void>();
const report = () => listeners.forEach((l) => l());

export class ErrorScreen extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  componentDidCatch(e: unknown) { tell(e); }
  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div role="alert" className="drag flex h-full flex-col items-center justify-center gap-4 bg-shell-frame text-casuro-dark">
        <h1 className="text-[15px] font-medium">Something went wrong</h1>
        <div className="no-drag flex gap-1.5">
          {window.api.trouble && <Button kind="quiet" onClick={report}>Report a problem</Button>}
          <Button onClick={() => location.reload()}>Reload</Button>
        </div>
      </div>
    );
  }
}

/** Once in the window, beside the app: the menu opens it, or the error screen. */
export function Report() {
  const [open, setOpen] = useState(false), trouble = window.api.trouble;
  useEffect(() => {
    if (!trouble) return;
    const show = () => setOpen(true), off = trouble.onReport(show);
    listeners.add(show);
    void trouble.ready();
    return () => { off(); listeners.delete(show); };
  }, [trouble]);
  return open && trouble ? <Form trouble={trouble} onClose={() => setOpen(false)} /> : null;
}

function Form({ trouble, onClose }: { trouble: NonNullable<typeof window.api.trouble>; onClose: () => void }) {
  const [text, setText] = useState(""), [viewing, setViewing] = useState(false), [copied, setCopied] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState("");
  const [there, setThere] = useState<{ log: string; canOpen: boolean } | null>(null), end = useRef<HTMLPreElement>(null);
  useEffect(() => { trouble.get().then(setThere, complain); }, [trouble]);
  useEffect(() => { if (viewing) end.current?.scrollTo(0, end.current.scrollHeight); }, [viewing]);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t); }, [copied]);
  const ready = !!text.trim() && !!there && !busy;
  const go = async (how: "open" | "save") => {
    if (!ready) return;
    setBusy(true); setFailed("");
    try { if ((await trouble[how](text)) !== false) { onClose(); return; } } catch (e) { setFailed(errorText(e)); }
    setBusy(false);
  };
  const main = there?.canOpen ? "open" : "save";
  return (
    <Dialog title="Report a problem" onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void go(main); }}
        onKeyDown={(e) => { if (e.key === "Enter" && e.metaKey && !e.nativeEvent.isComposing) { e.preventDefault(); void go(main); } }}>
        <textarea data-focus aria-label="What happened?" placeholder="What happened?" rows={5} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} className={areaClass} />
        {there?.log && (
          <div className="-mx-2 flex h-6 items-center gap-1">
            <Button small kind="plain" aria-expanded={viewing} onClick={() => setViewing(!viewing)}>{viewing ? "Hide the log" : "View the log"}</Button>
            <Button small kind="plain" onClick={() => navigator.clipboard.writeText(there.log).then(() => setCopied(true), complain)}>{copied ? "Copied" : "Copy the log"}</Button>
          </div>
        )}
        {viewing && <pre ref={end} data-selectable tabIndex={0} aria-label="The log" className="max-h-52 overflow-auto overscroll-contain rounded-md bg-tint/5 p-2 font-mono text-[11px] leading-4 break-words whitespace-pre-wrap select-text">{there?.log}</pre>}
        {failed && <p role="alert" className="text-[13px] leading-5 text-destructive">{failed}</p>}
        <div className={cn("flex justify-end gap-1.5", !there && "invisible")}>
          {there?.canOpen && <Button kind="quiet" disabled={!ready} onClick={() => void go("save")}>Save</Button>}
          <Button type="submit" disabled={!ready}>{there?.canOpen ? "Open issue" : "Save"}<Keys /></Button>
        </div>
      </form>
    </Dialog>
  );
}
