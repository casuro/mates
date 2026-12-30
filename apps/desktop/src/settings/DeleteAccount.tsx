import { useState } from "react";
import { Button, Dialog, inputClass, Labelled } from "../kit";
import { complain, errorText } from "../lib";
import type { AccountDeletion } from "../types";
import { Row, Section } from "./kit";
import { Foot, Wrong } from "./parts";

const WORD = "DELETE"; // as on the iPhone
const listed = (names: string[]) => new Intl.ListFormat("en").format(names);

/** What goes is the server's word; it goes for good, so a word is typed first. */
function DeleteDialog({ plan, onClose }: { plan: AccountDeletion; onClose: () => void }) {
  const [typed, setTyped] = useState(""), [busy, setBusy] = useState(false), [wrong, setWrong] = useState(""), sure = typed.trim().toUpperCase() === WORD;
  const remove = async () => {
    if (!sure || busy) return;
    setBusy(true); setWrong("");
    try { await window.api.deleteAccount!(); onClose(); } catch (e) { setWrong(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title="Delete your account?" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void remove(); }}>
        <div className="mb-3 flex flex-col gap-2 [overflow-wrap:anywhere]">
          <p>{plan.removes.length ? `${listed(plan.removes)} ${plan.removes.length > 1 ? "are" : "is"} deleted for good, with every mate, app and chat in ${plan.removes.length > 1 ? "them" : "it"}.` : "Your account is deleted for good."}</p>
          {plan.leaves.length > 0 && <p>You leave {listed(plan.leaves)}, and your mates there are deleted.</p>}
          <p>Mates on this Mac stay.</p>
        </div>
        <Labelled label={`Type ${WORD}`}><input data-focus autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} className={inputClass} /></Labelled>
        {wrong && <Wrong>{wrong}</Wrong>}
        <Foot>
          <Button kind="plain" onClick={onClose}>Cancel</Button>
          <Button type="submit" kind="danger" disabled={busy || !sure}>Delete</Button>
        </Foot>
      </form>
    </Dialog>
  );
}

/** The person's Mates Cloud account. */
export function DeleteAccount() {
  const [plan, setPlan] = useState<AccountDeletion | null>(null), [busy, setBusy] = useState(false), close = () => setPlan(null);
  const ask = async () => { setBusy(true); try { setPlan(await window.api.accountDeletion!()); } catch (e) { complain(e); } finally { setBusy(false); } };
  return <>
    <Section>
      <Row label="Delete account"><Button kind="quiet" className="text-destructive!" disabled={busy} onClick={() => void ask()}>Delete</Button></Row>
    </Section>
    {plan && (plan.blocked === null ? <DeleteDialog plan={plan} onClose={close} /> : (
      <Dialog whole title="Your account can't be deleted yet" onClose={close}>
        <p className="[overflow-wrap:anywhere]">{plan.blocked}</p>
        <Foot><Button data-focus onClick={close}>OK</Button></Foot>
      </Dialog>
    ))}
  </>;
}
