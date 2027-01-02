import { useEffect, useState } from "react";
import { Check, Link, Share } from "./icons";
import { Button, Confirm, Dialog } from "./kit";
import { complain, errorText } from "./lib";
import { ask } from "./panes";
import type { Mate, MateCopy } from "./types";

/** Opens the dialog, or says why this mate cannot be shared. */
export async function shareMate(mateId: string) {
  try { ask({ what: "share", mateId, copy: await window.api.mateShare.get(mateId) }); } catch (e) { complain(e); }
}

/** Under a reply: the mate made its copy ready. Only the newest one can be opened (`open`), since it took the place of the others. */
export const SharePrepared = ({ mateId, open }: { mateId: string; open: boolean }) => (
  <div className="flex min-h-7 items-center gap-2">
    <Share size={15} className="shrink-0 text-chat-foreground-faint" />
    <span className="min-w-0 truncate">Prepared a copy to share</span>
    {open && <Button small kind="quiet" onClick={() => void shareMate(mateId)}>Share</Button>}
  </div>
);

/** The mate as one file, which its owner reads and may change. That text is what goes out. */
export function ShareMate({ mate, copy: given, onClose }: { mate: Mate; copy: MateCopy; onClose: () => void }) {
  const api = window.api.mateShare, [copy, setCopy] = useState(given), [text, setText] = useState(given.start), [busy, setBusy] = useState(false), [copied, setCopied] = useState(false), [stopping, setStopping] = useState(false), [error, setError] = useState("");
  const write = (next: string) => { setError(""); setText(next); };
  const run = async (work: () => Promise<void>) => { if (busy) return; setBusy(true); setError(""); try { await work(); } catch (e) { setError(errorText(e)); } setBusy(false); };
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t); }, [copied]);
  return (
    <Dialog title={`Share ${mate.name}`} form="large" onClose={onClose}>
      <textarea data-focus aria-label="The file that is shared" value={text} spellCheck={false} onChange={(e) => write(e.target.value)} className="plain-focus min-h-0 w-full flex-1 resize-none rounded-lg bg-(--quiet) p-3 font-mono text-xs leading-5 text-foreground" />
      {error && <p role="alert" data-selectable className="mt-3 shrink-0 text-[13px] leading-5 [overflow-wrap:anywhere] text-destructive">{error}</p>}
      <div className="mt-4 flex shrink-0 items-center gap-1.5">
        {copy.shared && <Button small kind="quiet" disabled={busy} onClick={() => setStopping(true)}>Stop sharing</Button>}
        <span className="flex-1" />
        {text !== copy.text && <Button small kind="quiet" disabled={busy} onClick={() => write(copy.text)}>Start over</Button>}
        <Button small disabled={busy || !text.trim()} onClick={() => void run(async () => { await api.copy(mate.id, text); setCopied(true); setCopy({ ...copy, shared: true }); })}>{copied ? <Check size={12} /> : <Link size={12} />}<span aria-live="polite">{copied ? "Link copied" : "Copy link"}</span></Button>
      </div>
      {stopping && <Confirm title={`Stop sharing ${mate.name}?`} yes="Stop sharing" onClose={() => setStopping(false)} onYes={async () => { await run(async () => { await api.stop(mate.id); setCopy({ ...copy, shared: false }); }); setStopping(false); }} />}
    </Dialog>
  );
}
