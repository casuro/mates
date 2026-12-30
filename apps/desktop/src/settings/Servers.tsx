import { useEffect, useRef, useState } from "react";
import { isEnded } from "../cloud";
import { Pencil, Plus, Server, Trash } from "../icons";
import { Button, Confirm, Dialog, inputClass, Labelled } from "../kit";
import { attempt, complain, errorText } from "../lib";
import { useAppState } from "../panes";
import { Empty, Page, Row, Section } from "./kit";
import { RowMenu } from "./parts";

/** The person's own server, in the place of Mates Cloud. */
export default function Servers() {
  const { cloud } = useAppState(), { useServer } = window.api, own = cloud.server?.own ? cloud.server : null;
  // Its name is kept there, so it has to be in reach.
  const canRename = !!own && cloud.link === "ready" && !!cloud.account?.admin && !!window.api.settings;
  const [adding, setAdding] = useState(false), [leaving, setLeaving] = useState(false), [naming, setNaming] = useState(false);
  return (
    <Page title="Servers" action={useServer && <Button onClick={() => setAdding(true)}><Plus size={14} />Add a server</Button>}>
      <Section>{own ? (
        <Row icon={<Server size={16} />} value={<span data-selectable title={own.url}>{new URL(own.url).host}</span>}
          label={canRename ? <button type="button" title="Rename" onClick={() => setNaming(true)} className="plain-focus block max-w-full truncate rounded-sm text-left hover:underline focus-visible:bg-tint/14">{own.name}</button> : own.name}>
          <RowMenu label={`More for ${own.name}`} items={[
            ...(canRename ? [{ label: "Rename", icon: <Pencil size={15} />, onPick: () => setNaming(true) }] : []),
            { label: "Remove", icon: <Trash size={15} />, danger: true, onPick: () => setLeaving(true) },
          ]} />
        </Row>
      ) : <Empty>No servers</Empty>}</Section>
      {adding && <AddServer onClose={() => setAdding(false)} />}
      {own && naming && <Rename name={own.name} onClose={() => setNaming(false)} />}
      {own && leaving && <Confirm title={`Remove ${own.name}?`} yes="Remove" onClose={() => setLeaving(false)} onYes={async () => { if (await attempt(useServer!(null))) setLeaving(false); }} />}
    </Page>
  );
}

/** On the server itself, as its web app does it under Settings > Server. */
function Rename({ name: was, onClose }: { name: string; onClose: () => void }) {
  const [name, setName] = useState(was), [error, setError] = useState(""), [busy, setBusy] = useState(false), words = name.trim();
  const save = async () => {
    if (words === was) return onClose();
    setBusy(true); setError("");
    try { await window.api.settings!.renameOrganization(words); onClose(); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title="Rename" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (words && !busy) void save(); }}>
        <input data-focus aria-label="Name" value={name} maxLength={40} autoComplete="off" spellCheck={false} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} className={inputClass} />
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex justify-end gap-1"><Button kind="plain" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!words || busy}>Save</Button></div>
      </form>
    </Dialog>
  );
}

/** A server of the person's own in the place of Mates Cloud, signed in to in the browser. An older one asks for their email and password here, which are sent once; the password is not kept. */
function AddServer({ onClose }: { onClose: () => void }) {
  const state = useAppState(), again = state.cloud.server?.own && (isEnded(state) || !state.cloud.account);
  const [address, setAddress] = useState(again ? new URL(state.cloud.server!.url).host : ""), [as, setAs] = useState<{ email: string; password: string }>(), [error, setError] = useState(""), [busy, setBusy] = useState(false), here = useRef(true);
  const ready = address.trim() && (!as || (as.email.trim() && as.password)) && !busy;
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const add = async () => {
    setBusy(true); setError("");
    try {
      const wants = await window.api.useServer!(address.trim(), as);
      if (!here.current) return;
      if (wants === "password") { setAs({ email: "", password: "" }); setBusy(false); } else onClose();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const close = () => { if (busy && !as) void window.api.signOut?.("signing-in").catch(complain); onClose(); };
  return (
    <Dialog title="Add a server" onClose={close}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready) void add(); }}>
        <Labelled label="Address"><input data-focus className={inputClass} value={address} readOnly={busy} onChange={(e) => { setAddress(e.target.value); setAs(undefined); setError(""); }} placeholder="mates.example.com" spellCheck={false} autoCapitalize="off" /></Labelled>
        {as && <>
          <Labelled label="Email"><input type="email" autoFocus autoComplete="off" spellCheck={false} autoCapitalize="off" className={inputClass} value={as.email} onChange={(e) => setAs({ ...as, email: e.target.value })} /></Labelled>
          <Labelled label="Password"><input type="password" autoComplete="off" className={inputClass} value={as.password} onChange={(e) => setAs({ ...as, password: e.target.value })} /></Labelled>
        </>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex justify-end gap-1 pt-1">
          <Button kind="plain" onClick={close}>Cancel</Button>
          <Button type="submit" disabled={!ready}>{busy && !as ? "Finish in your browser" : "Add"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
