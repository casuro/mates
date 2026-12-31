import { useEffect, useState } from "react";
import { Button, Dialog } from "./kit";
import { attempt } from "./lib";
import type { PhoneLink } from "./types";

/** The iPhones of this Mac, as they are now. null until it is known. */
export function usePhoneLink() {
  const [link, setLink] = useState<PhoneLink | null>(null);
  useEffect(() => {
    let heard = false;
    const off = window.api.phoneLink.onChange((now) => { heard = true; setLink(now); });
    void window.api.phoneLink.get().then((now) => { if (!heard) setLink(now); }, () => {});
    return off;
  }, []);
  return link;
}

/** Over whatever is open: somebody scanned the code of Settings > iPhone. Closed without an answer it is a no. */
export function PhoneAsk() {
  const asking = usePhoneLink()?.asking, [busy, setBusy] = useState(false);
  if (!asking) return null;
  const say = async (yes: boolean) => { setBusy(true); try { await attempt(window.api.phoneLink.allow(asking.id, yes)); } finally { setBusy(false); } };
  return (
    <Dialog key={asking.id} whole title={`Allow ${asking.name}?`} onClose={() => void say(false)}>
      <p>It can read the chats of the mates on this Mac, write to them and say yes or no for you.</p>
      <div className="mt-4 flex justify-end gap-1">
        <Button kind="plain" disabled={busy} data-focus onClick={() => void say(false)}>Don’t allow</Button>
        <Button disabled={busy} onClick={() => void say(true)}>Allow</Button>
      </div>
    </Dialog>
  );
}
