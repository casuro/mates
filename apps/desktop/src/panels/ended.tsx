import { useSignIn } from "../Account";
import { isEnded } from "../cloud";
import { Button } from "../kit";
import { cn } from "../lib";
import { useAppState } from "../panes";
import type { Home } from "../types";

// While the sign-in to Mates Cloud has ended, what is there is as last seen, and nothing of it can be changed.

export const useEnded = () => isEnded(useAppState());
/** Whether something that lives there can only be looked at now. */
export const useStill = (home: Home | undefined) => useEnded() && home === "cloud";

/** The way on, where nothing was seen before, or where something would be done. */
export function SignInHere({ className }: { className?: string }) {
  const { waiting, start, cancel } = useSignIn(useAppState());
  return (
    <div aria-live="polite" className={cn("flex items-center justify-center gap-2 text-muted-foreground", className)}>
      {waiting ? <>Finish in your browser<Button kind="plain" small onClick={cancel}>Cancel</Button></> : <Button kind="quiet" small onClick={start}>Sign in</Button>}
    </div>
  );
}
