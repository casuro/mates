import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { hostName } from "../cloud";
import { Archive, Copy, Download, Ellipsis, Eye, Pencil, Plus, Upload } from "../icons";
import { areaClass, Button, Confirm, Dialog, inputClass, Labelled, Menu, Segments } from "../kit";
import { attempt, cn, complain, errorText } from "../lib";
import { useAppState } from "../panes";
import type { SettingsApi, Skill, SkillDraft } from "../types";
import { CloudPage } from "./cloud";
import { Empty, KeptSwitch, SearchField, Section, Tag, Value } from "./kit";

const TITLE = 60, DESCRIPTION = 300, INSTRUCTIONS = 20_000; // the server's limits (apps/web/convex/lib/skills.ts)
type Editing = { skill?: Skill; readOnly: boolean };

/** The organization's library: everyone reads it, its admins write it. */
export default function Skills() {
  const state = useAppState();
  const [words, setWords] = useState(""), [editing, setEditing] = useState<Editing | null>(null), [archiving, setArchiving] = useState<Skill | null>(null), w = words.trim().toLowerCase();
  return (
    <CloudPage id="skills" action={({ canChange }) => canChange && <Button onClick={() => setEditing({ readOnly: false })}><Plus size={14} />New skill</Button>}>{({ skills, canChange }, api) => {
      const shown = skills.filter((s) => !w || `${s.title} ${s.description}`.toLowerCase().includes(w));
      return <>
        <div>
          {skills.length > 8 && <SearchField label="Search skills" value={words} onChange={setWords} className="mb-2 w-[200px]" />}
          <Section>
            {!shown.length ? <Empty>{w ? "Nothing found" : "No skills yet"}</Empty> : <ul>{shown.map((s) => {
              const own = s.own && canChange, copy = () => void api.skillFile(s).then((text) => navigator.clipboard.writeText(text)).catch(complain);
              return (
                <li key={s.ref} className="flex min-h-12 items-center gap-3 py-1.5">
                  <button type="button" onClick={() => setEditing({ skill: s, readOnly: !own })} className={cn("min-w-0 flex-1 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50", !s.on && "opacity-55")}>
                    <span className="flex items-center gap-1.5"><span className="truncate font-medium">{s.title}</span>{!s.own && <Tag>{hostName(state)}</Tag>}</span>
                    <span className="block truncate text-xs leading-[17px] text-muted-foreground">{s.description}</span>
                  </button>
                  {canChange ? <KeptSwitch label={`Use ${s.title}`} on={s.on} onSave={(on) => api.setSkill(s.ref, on)} /> : <Value>{s.on ? "On" : "Off"}</Value>}
                  <Menu label={`More for ${s.title}`} align="right" trigger={<Ellipsis size={16} />} items={[
                    own ? { label: "Edit", icon: <Pencil size={15} />, onPick: () => setEditing({ skill: s, readOnly: false }) } : { label: "View", icon: <Eye size={15} />, onPick: () => setEditing({ skill: s, readOnly: true }) },
                    { label: "Copy SKILL.md", icon: <Copy size={15} />, onPick: copy },
                    { label: "Download", icon: <Download size={15} />, onPick: () => void api.skillFile(s).then((text) => download(text, s.title)).catch(complain) },
                    ...(own ? ["line" as const, { label: "Archive", icon: <Archive size={15} />, danger: true, onPick: () => setArchiving(s) }] : []),
                  ]} />
                </li>
              );
            })}</ul>}
          </Section>
        </div>
        {editing && <Editor {...editing} api={api} onClose={() => setEditing(null)} />}
        {archiving && <Confirm title={`Archive ${archiving.title}?`} yes="Archive" onClose={() => setArchiving(null)} onYes={async () => { if (await attempt(api.archiveSkill(archiving.ref))) setArchiving(null); }} />}
      </>;
    }}</CloudPage>
  );
}

function download(text: string, title: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" })), a = document.createElement("a");
  a.href = url; a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "skill"}.SKILL.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** One skill, written, changed or read: its fields, or the file an agent reads. */
function Editor({ skill, readOnly, api, onClose }: Editing & { api: SettingsApi; onClose: () => void }) {
  const first: SkillDraft = { title: skill?.title ?? "", description: skill?.description ?? "", instructions: skill?.instructions ?? "" };
  const [draft, setDraft] = useState(first), [view, setView] = useState<"fields" | "file">("fields"), [file, setFile] = useState(""), [opened, setOpened] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [leaving, setLeaving] = useState(false), [copied, setCopied] = useState(false);
  const picker = useRef<HTMLInputElement>(null), changed = !readOnly && (JSON.stringify(draft) !== JSON.stringify(first) || (view === "file" && file !== opened));
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t); }, [copied]);
  const set = (patch: Partial<SkillDraft>) => { setDraft((d) => ({ ...d, ...patch })); setError(""); };
  /** The fields as the file says them, or null with the reason shown. */
  const read = async (text: string) => { try { const d = await api.readSkillFile(text); setDraft(d); setError(""); return d; } catch (e) { setError(errorText(e)); return null; } };
  const show = async (to: "fields" | "file") => {
    if (busy || to === view) return;
    setBusy(true);
    try {
      if (to === "file") { const text = await api.skillFile(draft); setFile(text); setOpened(text); setError(""); setView("file"); }
      else if (readOnly || file === opened || await read(file)) { setError(""); setView("fields"); }
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  const bring = async (f?: File) => { if (!f) return; const text = await f.text(); if (await read(text)) setView("fields"); else { setFile(text); setOpened(""); setView("file"); } };
  const save = async () => {
    setBusy(true); setError("");
    const now = view === "file" ? await read(file) : draft;
    if (now) try { await api.saveSkill({ ...now, title: now.title.trim(), description: now.description.trim(), ...(skill && { ref: skill.ref }) }); onClose(); return; } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  const ready = view === "file" ? !!file.trim() : !!(draft.title.trim() && draft.description.trim() && draft.instructions.trim());
  const leave = () => { if (busy) return; if (changed) setLeaving(true); else onClose(); };
  return (
    <Dialog title={readOnly ? skill!.title : skill ? "Edit skill" : "New skill"} form="large" onClose={leave}>
      <div className="mb-3 flex shrink-0 items-center gap-1">
        <Segments label="View" value={view} onChange={(v) => void show(v)} options={[{ id: "fields", label: "Document" }, { id: "file", label: "SKILL.md" }]} />
        <span className="flex-1" />
        {!readOnly && <><input ref={picker} type="file" accept=".md,.markdown,text/markdown,text/plain" hidden onChange={(e) => { void bring(e.target.files?.[0]); e.target.value = ""; }} /><Button kind="plain" onClick={() => picker.current?.click()}><Upload size={14} />Import</Button></>}
        <Button kind="plain" onClick={() => void (view === "file" ? Promise.resolve(file) : api.skillFile(draft)).then((t) => navigator.clipboard.writeText(t)).then(() => setCopied(true), complain)}><Copy size={14} />{copied ? "Copied" : "Copy"}</Button>
      </div>
      {view === "file" ? <textarea aria-label="SKILL.md" value={file} readOnly={readOnly} spellCheck={false} onChange={(e) => { setFile(e.target.value); setError(""); }} className={cn(areaClass, "min-h-0 flex-1 px-3! py-2! font-mono text-xs! leading-5")} />
        : readOnly ? (
          <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border px-4 py-3">
            <p data-selectable className="mb-3 border-b border-border pb-3 text-muted-foreground">{draft.description}</p>
            <div data-selectable className="prose text-[13px]! leading-5!"><Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ children }) => <span className="underline">{children}</span>, img: () => null }}>{draft.instructions}</Markdown></div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <Labelled label="Name"><input data-focus className={inputClass} value={draft.title} maxLength={TITLE} placeholder="Our support tone" onChange={(e) => set({ title: e.target.value })} /></Labelled>
            <Labelled label="When to use it"><textarea className={areaClass} rows={2} value={draft.description} maxLength={DESCRIPTION} placeholder="Use when writing any customer message." onChange={(e) => set({ description: e.target.value })} /></Labelled>
            <Labelled label="Instructions" className="flex! min-h-0 flex-1 flex-col"><textarea className={cn(areaClass, "min-h-[80px] flex-1 leading-5")} value={draft.instructions} placeholder="Write what the mate should know and do." onChange={(e) => set({ instructions: e.target.value })} /></Labelled>
          </div>
        )}
      <div className="mt-3 flex shrink-0 items-center gap-1">
        <span className="min-w-0 flex-1">{error ? <span role="alert" data-selectable className="text-destructive">{error}</span> : view === "fields" && draft.instructions.length > INSTRUCTIONS * 0.8 && <span className={cn("text-xs tabular-nums", draft.instructions.length > INSTRUCTIONS ? "text-destructive" : "text-muted-foreground")}>{draft.instructions.length.toLocaleString("en-US")} of {INSTRUCTIONS.toLocaleString("en-US")}</span>}</span>
        {readOnly ? <Button kind="quiet" onClick={onClose}>Close</Button> : <><Button kind="plain" onClick={leave}>Cancel</Button><Button disabled={busy || !ready} onClick={() => void save()}>{skill ? "Save" : "Add"}</Button></>}
      </div>
      {leaving && <Confirm title="Leave without saving?" yes="Leave" onClose={() => setLeaving(false)} onYes={onClose} />}
    </Dialog>
  );
}
