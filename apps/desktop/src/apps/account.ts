import { useCallback, useEffect, useState } from "react";
import { useSignIn } from "../Account";
import { useAppState } from "../panes";
import { isIn } from "../RunsOn";

/** For what only somebody signed in to Casuro can do: signed out, `run` opens the sign-in first and does it after. */
export function useWithAccount() {
  const state = useAppState(), inside = isIn(state), { waiting, start, cancel: stop } = useSignIn(state), [next, setNext] = useState<{ go: () => void } | null>(null), { link } = state.cloud;
  const over = !waiting && (link === "signed-out" || link === "ended"); // given up: a later sign-in is not for this
  useEffect(() => { if (next && (inside || over)) { setNext(null); if (inside) next.go(); } }, [next, inside, over]);
  const run = (go: () => void) => { if (inside) go(); else { setNext({ go }); start(); } };
  const cancel = useCallback(() => { setNext(null); stop(); }, [stop]);
  return { waiting: next !== null && waiting, run, cancel };
}
