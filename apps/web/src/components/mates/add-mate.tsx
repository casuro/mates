"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAction } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useAccount } from "@/components/account-provider";
import { errorMessage } from "@/components/apps/logic";
import { AuthFrame, GO, Refused } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";
import { avatarOfPicture } from "@/lib/own-avatar";
import { PRODUCT_NAME } from "@/lib/site";
import { MateAvatar } from "./mate-avatar";

// Adding a shared mate. Its page's Add leads behind the sign-in, to an address
// that anybody could send around too, so it adds only in the tab where Add was
// pressed. Opened in any other way, it leads to the page first. `seen` is the
// mark of what that page showed: if it was changed since, nothing is added.
const PRESSED = "mates:add-from-link";

export function AddLink({ token, seen }: { token: string; seen: string }) {
  const press = () => {
    try {
      sessionStorage.setItem(PRESSED, token);
    } catch {
      // No storage in this browser: the next page asks once more.
    }
  };
  return (
    <Button asChild variant="casuroDark" className="h-11 w-full rounded-full text-[14px]">
      <a href={`/mate/${token}/add?seen=${seen}`} onClick={press}>Add to {PRODUCT_NAME}</a>
    </Button>
  );
}

/** Null when this browser does not say. */
function wasPressed(token: string): boolean | null {
  try {
    return sessionStorage.getItem(PRESSED) === token;
  } catch {
    return null;
  }
}

const isChanged = (error: unknown) => (error as { data?: { code?: unknown } } | null)?.data?.code === "mate_changed";

/** What it looks like: its animal, or its own picture. */
type Look = { shape: string; picture: string | null };

export function AddMate({ token, seen, name, ...look }: Look & { token: string; seen: string; name: string }) {
  const router = useRouter();
  const { accountId } = useAccount();
  const add = useAction(api.mates.links.add);
  // Shown only once there is a session, so never drawn on the server.
  const [pressed] = useState(() => wasPressed(token));
  const [state, setState] = useState<"adding" | "asking" | "changed">(pressed === null ? "asking" : "adding");
  const [error, setError] = useState("");
  const begun = useRef(false);

  const go = useCallback(async () => {
    try {
      const mateId = await add({
        token,
        seen,
        organizationId: accountId as Id<"organizations">,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        locale: navigator.language,
        acceptLanguage: navigator.languages.join(","),
      });
      router.replace(`/mates/${mateId}`);
    } catch (e) {
      setError(errorMessage(e, "That did not work. Try again."));
      setState(isChanged(e) ? "changed" : "asking");
    }
  }, [accountId, add, router, seen, token]);

  useEffect(() => {
    if (pressed === false) router.replace(`/mate/${token}`);
    if (!pressed || !accountId || begun.current) return;
    begun.current = true;
    sessionStorage.removeItem(PRESSED); // once, not on every visit
    void go();
  }, [accountId, go, pressed, router, token]);

  const press = () => {
    if (!accountId) return;
    setState("adding");
    setError("");
    void go();
  };
  return pressed === false ? null : <AddMateView {...look} token={token} name={name} state={state} error={error} onAdd={press} />;
}

export function AddMateView({ token, name, shape, picture, state, error, onAdd }: Look & { token: string; name: string; state: "adding" | "asking" | "changed"; error: string; onAdd: () => void }) {
  const face = <MateAvatar name={name} label="" shape={shape} avatar={avatarOfPicture(picture)} size={72} />;
  if (state === "changed")
    return (
      <AuthFrame title={`${name} was changed`} face={face}>
        <Button asChild variant="casuroDark" className={GO}>
          <a href={`/mate/${token}`}>Look at it again</a>
        </Button>
      </AuthFrame>
    );
  return (
    <AuthFrame title={state === "adding" ? `Adding ${name}` : `Add ${name}?`} face={face}>
      {state === "asking" && (
        <div className="flex w-full flex-col gap-2">
          <Button variant="casuroDark" className={GO} onClick={onAdd}>Add</Button>
          <Refused>{error}</Refused>
        </div>
      )}
    </AuthFrame>
  );
}
