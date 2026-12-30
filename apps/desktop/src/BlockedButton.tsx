import { Button } from "./kit";
import { attempt } from "./lib";
import type { Account, CloudServer } from "./types";

export const takeStep = () => void attempt(window.api.takeStep?.() ?? Promise.resolve());

/** What to do about `account.blocked`, on the web: the step the server waits for, or its billing. A server of the person's own has neither. */
export function BlockedButton({ account, server }: { account: Account; server: CloudServer | undefined }) {
  if (account.step) return <Button kind="quiet" small onClick={takeStep}>{account.step}</Button>;
  return server?.own ? null : <Button kind="quiet" small onClick={() => void attempt(window.api.settings!.openWeb("billing"))}>Open billing</Button>;
}
