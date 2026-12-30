import { useCallback, useEffect, useState } from "react";
import { Globe, Trash } from "../icons";
import { Confirm, IconButton } from "../kit";
import { attempt, errorText } from "../lib";
import type { Login } from "../types";
import { Empty, Loading, Page, Row, Section, Trouble } from "./kit";

/** The logins kept for the mates on this Mac, one for a site. */
export default function Logins() {
  const [logins, setLogins] = useState<Login[] | null>(null), [wrong, setWrong] = useState(""), [leaving, setLeaving] = useState<Login | null>(null);
  const read = useCallback(async () => {
    setWrong("");
    try { setLogins(await window.api.logins.list()); } catch (e) { setWrong(errorText(e)); }
  }, []);
  useEffect(() => { void read(); }, [read]);
  return (
    <Page title="Logins">
      <Section>{wrong ? <Trouble words={wrong} onRetry={() => void read()} /> : !logins ? <Loading /> : logins.length ? <ul>
        {logins.map((l) => (
          <Row key={l.site} as="li" icon={<Globe size={16} />} label={l.site} value={l.username ? <span data-selectable title={l.username}>{l.username}</span> : undefined}>
            <IconButton label={`Remove ${l.site}`} onClick={() => setLeaving(l)}><Trash size={15} /></IconButton>
          </Row>
        ))}
      </ul> : <Empty>No saved logins</Empty>}</Section>
      {leaving && <Confirm title={`Remove and sign out of ${leaving.site}?`} yes="Remove" onClose={() => setLeaving(null)} onYes={async () => { if (await attempt(window.api.logins.remove(leaving.site))) { setLeaving(null); await read(); } }} />}
    </Page>
  );
}
