import { useState } from "react";
import { Building } from "../icons";
import { Button, Dialog, inputClass, Labelled } from "../kit";
import { errorText } from "../lib";
import { useAppState } from "../panes";
import type { OrganizationSettings, SettingsApi } from "../types";
import { CloudPage } from "./cloud";
import { Row, Section, TextField } from "./kit";
import { Foot, useBusy, Wrong } from "./parts";

function Logo({ org, api }: { org: OrganizationSettings; api: SettingsApi }) {
  const [busy, run] = useBusy();
  return (
    <Row label="Logo" icon={<span className="flex size-9 items-center justify-center overflow-hidden rounded-lg bg-tint/10 text-muted-foreground">{org.picture ? <img src={org.picture} alt="" draggable={false} className="size-full object-cover" /> : <Building size={18} />}</span>}>
      <Button kind="quiet" disabled={busy} onClick={() => void run(() => api.chooseLogo())}>{org.picture ? "Replace" : "Upload"}</Button>
    </Row>
  );
}

/** Everything in it goes for good, so its name is typed first. */
function DeleteDialog({ org, api, onClose }: { org: OrganizationSettings; api: SettingsApi; onClose: () => void }) {
  // The one that was shown when it was opened, whatever comes in meanwhile.
  const [shown] = useState(org), [typed, setTyped] = useState(""), [busy, setBusy] = useState(false), [wrong, setWrong] = useState("");
  const remove = async () => {
    setBusy(true); setWrong("");
    try { await api.deleteOrganization(shown.id); onClose(); } catch (e) { setWrong(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title={`Delete ${shown.name}?`} onClose={onClose}>
      <p className="mb-3">Its members, its mates and everything in them are deleted for good.</p>
      <Labelled label={`Type ${shown.name}`}><input data-focus autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} className={inputClass} /></Labelled>
      {wrong && <Wrong>{wrong}</Wrong>}
      <Foot>
        <Button kind="plain" onClick={onClose}>Cancel</Button>
        <Button kind="danger" disabled={busy || typed.trim() !== shown.name.trim()} onClick={() => void remove()}>Delete</Button>
      </Foot>
    </Dialog>
  );
}

export default function Organization() {
  const [asking, setAsking] = useState(false), own = !!useAppState().cloud.server?.own;
  return (
    <CloudPage id="organization">{(org, api) => <>
      <Section>
        <Logo org={org} api={api} />
        <Row label="Name"><TextField label="Name" needed maxLength={own ? 40 : 80} value={org.name} onSave={(name) => api.renameOrganization(name)} /></Row>
      </Section>
      {!own && <Section>
        <Row label="Delete organization" value={org.canDelete ? undefined : "Only an owner can"}>
          <Button kind="quiet" className="text-destructive!" disabled={!org.canDelete} onClick={() => setAsking(true)}>Delete</Button>
        </Row>
      </Section>}
      {asking && <DeleteDialog org={org} api={api} onClose={() => setAsking(false)} />}
    </>}</CloudPage>
  );
}
