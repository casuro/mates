import { useState } from "react";
import { Check, Copy } from "../icons";
import { Button, Confirm, Dialog, IconButton, inputClass, Labelled } from "../kit";
import { attempt, cn, errorText } from "../lib";
import type { ApiKeysSettings, SettingsApi } from "../types";
import { CloudPage, date } from "./cloud";
import { Empty, Section, Table, Tag, tdClass, trClass } from "./kit";
import { Foot, RowMenu, Wrong } from "./parts";

/** The key is told once: it is kept in this dialog alone, and goes with it. */
function CreateDialog({ api, onClose }: { api: SettingsApi; onClose: () => void }) {
  const [name, setName] = useState(""), [made, setMade] = useState<{ name: string; key: string } | null>(null), [seen, setSeen] = useState(false), [copied, setCopied] = useState(false), [busy, setBusy] = useState(false), [wrong, setWrong] = useState("");
  const create = async () => {
    setBusy(true); setWrong("");
    try { const got = await api.createKey(name.trim()); setMade({ name: got.name, key: got.key }); } catch (e) { setWrong(errorText(e)); }
    setBusy(false);
  };
  if (made) return (
    <Dialog key="made" wide title={made.name} onClose={onClose}>
      <p className="mb-3">Copy the key now. It is shown only once.</p>
      <div className="flex items-center gap-1.5">
        <input readOnly aria-label="Key" type={seen ? "text" : "password"} autoComplete="off" value={made.key} onFocus={(e) => e.currentTarget.select()} className={cn(inputClass, "font-mono text-xs!")} />
        <Button kind="plain" onClick={() => setSeen(!seen)}>{seen ? "Hide" : "Show"}</Button>
        <IconButton data-focus label={copied ? "Copied" : "Copy"} onClick={async () => { try { await navigator.clipboard.writeText(made.key); setCopied(true); } catch (e) { setWrong(errorText(e)); } }}>{copied ? <Check size={15} /> : <Copy size={15} />}</IconButton>
      </div>
      {wrong && <Wrong>{wrong}</Wrong>}
      <Foot><Button onClick={onClose}>Done</Button></Foot>
    </Dialog>
  );
  return (
    <Dialog key="new" title="Create key" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) void create(); }}>
        <Labelled label="Name"><input data-focus autoComplete="off" spellCheck={false} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className={inputClass} /></Labelled>
        {wrong && <Wrong>{wrong}</Wrong>}
        <Foot><Button kind="plain" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!name.trim() || busy}>{busy ? "Creating" : "Create"}</Button></Foot>
      </form>
    </Dialog>
  );
}

type Key = ApiKeysSettings["keys"][number];
function Keys({ keys, api }: { keys: Key[]; api: SettingsApi }) {
  const [asking, setAsking] = useState<{ key: Key; what: "deactivate" | "delete" } | null>(null);
  return (
    <Section>
      {keys.length ? (
        <Table label="API keys" head={[{ name: "Name" }, { name: "Key" }, { name: "Status" }, { name: "Created", className: "text-right" }, { name: "Last used", className: "text-right" }, { name: "Uses", className: "text-right" }, { name: "More", hidden: true, className: "w-px" }]}>
          {keys.map((k) => (
            <tr key={k.id} className={trClass}>
              <td className={`${tdClass} w-full max-w-0`}><span className="block truncate font-medium" title={k.name}>{k.name}</span></td>
              <td className={`${tdClass} font-mono text-xs whitespace-nowrap text-muted-foreground`}>{k.start}...</td>
              <td className={tdClass}><Tag tone={k.active ? "good" : "quiet"}>{k.active ? "Active" : "Inactive"}</Tag></td>
              <td className={`${tdClass} text-right whitespace-nowrap`}>{date(k.createdAt)}</td>
              <td className={`${tdClass} text-right whitespace-nowrap`}>{k.lastUsedAt ? date(k.lastUsedAt) : "Never"}</td>
              <td className={`${tdClass} text-right tabular-nums`}>{k.uses.toLocaleString("en-US")}</td>
              <td className={tdClass}><RowMenu label={`More for ${k.name}`} items={[...(k.active ? [{ label: "Deactivate", onPick: () => setAsking({ key: k, what: "deactivate" }) }] : []), { label: "Delete", danger: true, onPick: () => setAsking({ key: k, what: "delete" }) }]} /></td>
            </tr>
          ))}
        </Table>
      ) : <Empty>No keys yet</Empty>}
      {asking && (
        <Confirm title={`${asking.what === "delete" ? "Delete" : "Deactivate"} ${asking.key.name}?`} yes={asking.what === "delete" ? "Delete" : "Deactivate"} onClose={() => setAsking(null)}
          onYes={async () => { await attempt(asking.what === "delete" ? api.deleteKey(asking.key.id) : api.deactivateKey(asking.key.id)); setAsking(null); }}>
          {asking.key.active && <p>What uses it stops working at once.</p>}
        </Confirm>
      )}
    </Section>
  );
}

export default function ApiKeys() {
  const [creating, setCreating] = useState(false);
  return (
    <CloudPage id="api-keys" action={() => <Button onClick={() => setCreating(true)}>Create key</Button>}>{(v, api) => <>
      <Keys keys={v.keys} api={api} />
      {creating && <CreateDialog api={api} onClose={() => setCreating(false)} />}
    </>}</CloudPage>
  );
}
