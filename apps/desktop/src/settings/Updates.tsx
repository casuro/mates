import { version } from "../../package.json";
import { Button } from "../kit";
import { complain } from "../lib";
import { useAppState } from "../panes";
import type { Update } from "../types";
import { Row } from "./kit";

const PRESS: Record<Update["state"], string> = { none: "Check for updates", checking: "Checking", downloading: "Downloading", ready: "Restart to update", failed: "Try again" };

/** The version of the app and what there is of a newer one. Only the version where the app cannot update itself. */
export function Updates() {
  const { update } = useAppState(), busy = update?.state === "checking" || update?.state === "downloading";
  const said = update?.state === "failed" ? "Update failed" : update?.waiting ? "Waiting for mates" : update?.newest ? "Up to date" : null;
  return (
    <Row label="Version" value={version}>
      {said && <span aria-live="polite" className="text-[13px] text-muted-foreground">{said}</span>}
      {update ? <Button kind="quiet" small aria-disabled={busy || undefined} className={busy ? "cursor-default text-muted-foreground" : undefined}
        onClick={() => { if (!busy) void window.api.installUpdate?.().catch(complain); }}>{update.waiting ? "Restart now" : PRESS[update.state]}</Button> : null}
    </Row>
  );
}
