import { useCallback, useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Smartphone, Trash } from "../icons";
import { Button, Confirm, IconButton } from "../kit";
import { attempt, errorText, when } from "../lib";
import { usePhoneLink } from "../phone-link";
import type { LinkedPhone } from "../types";
import { KeptSwitch, Loading, Page, Row, Section, Trouble } from "./kit";

/** The iPhones that talk to this Mac by themselves. What it needs is said in words here, since nothing on the Mac shows why a phone cannot find it. */
export default function IPhone() {
  const link = usePhoneLink(), [adding, setAdding] = useState(false), [leaving, setLeaving] = useState<LinkedPhone | null>(null);
  const phones = link?.phones ?? [], count = phones.length;
  useEffect(() => setAdding(false), [count]); // it was added
  if (!link) return <Page title="iPhone"><Section><Loading rows={1} /></Section></Page>;
  const { on, can, problem } = link, open = on && !problem;
  return (
    <Page title="iPhone">
      <Section>
        <Row label="Use your mates on your iPhone" value={!can ? "The Keychain of this Mac is not available" : problem ? <span role="alert" className="whitespace-normal text-destructive">{problem}</span> : undefined}>
          {can && <KeptSwitch label="Use your mates on your iPhone" on={on} onSave={(next) => window.api.phoneLink.set(next)} />}
        </Row>
      </Section>
      {open && (!count || adding) && <Section title="Add an iPhone" action={count > 0 && <Button kind="plain" small onClick={() => setAdding(false)}>Cancel</Button>}><Code waiting={link.asking?.name} /></Section>}
      {count > 0 && (
        <Section title="iPhones" action={open && !adding && <Button kind="quiet" small onClick={() => setAdding(true)}>Add an iPhone</Button>}>
          <ul>
            {phones.map((p) => (
              <Row key={p.id} as="li" icon={<Smartphone size={16} />} label={p.name} value={p.connected ? "Connected" : p.lost ? "Scan the code again: this Mac listens somewhere new" : `Last seen: ${when(p.seenAt)}`}>
                <IconButton label={`Remove ${p.name}`} onClick={() => setLeaving(p)}><Trash size={15} /></IconButton>
              </Row>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Good to know">
        <ul>
          {["Your iPhone and this Mac are on the same Wi-Fi, or both on Tailscale.", "This Mac is awake and Mates is open.", "macOS may ask whether Mates may accept incoming connections. Allow it.", "Everything between the two is encrypted. No account and no server is needed.", "Notifications go through Expo and Apple. What a mate said is in them only if you choose so on your iPhone."].map((line) => <li key={line} className="py-2.5 text-muted-foreground">{line}</li>)}
        </ul>
      </Section>
      {leaving && <Confirm title={`Remove ${leaving.name}?`} yes="Remove" onClose={() => setLeaving(null)} onYes={async () => { if (await attempt(window.api.phoneLink.remove(leaving.id))) setLeaving(null); }}><p>It is disconnected at once. To use it again, scan a new code.</p></Confirm>}
    </Page>
  );
}

/** The code, for as long as it is on the screen; a new one takes its place when it ends, or was used. */
function Code({ waiting }: { waiting?: string }) {
  const [code, setCode] = useState<{ url: string; ends: number } | null>(null), [wrong, setWrong] = useState("");
  const renew = useCallback(async () => {
    setWrong("");
    try { setCode(await window.api.phoneLink.showCode()); } catch (e) { setCode(null); setWrong(errorText(e)); }
  }, []);
  useEffect(() => { if (waiting) setCode(null); else void renew(); }, [waiting, renew]);
  useEffect(() => () => { void window.api.phoneLink.hideCode().catch(() => {}); }, []);
  useEffect(() => {
    if (!code) return;
    const t = setTimeout(() => void renew(), Math.max(1000, code.ends - Date.now()));
    const look = () => { if (Date.now() >= code.ends) void renew(); }; // the Mac was asleep
    window.addEventListener("focus", look);
    return () => { clearTimeout(t); window.removeEventListener("focus", look); };
  }, [code, renew]);
  if (wrong) return <Trouble words={wrong} onRetry={() => void renew()} />;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-4 py-4">
      {/* Dark on white in both themes, with its quiet edge, or a camera does not find it. */}
      <div className="flex size-[232px] shrink-0 items-center justify-center rounded-lg border border-border bg-white">
        {code && <QRCodeSVG value={code.url} size={216} level="M" marginSize={2} bgColor="#ffffff" fgColor="#111111" title="Code for your iPhone" />}
      </div>
      <ol className="flex min-w-0 flex-1 basis-56 list-decimal flex-col gap-2 pl-5">
        {waiting ? <li className="list-none">{waiting} is waiting for your answer.</li> : <><li>Open Mates on your iPhone and choose “Connect to my Mac”.</li><li>Scan this code.</li><li>Allow the iPhone here.</li></>}
      </ol>
    </div>
  );
}
