"use client";

import { Button } from "@/components/ui/button";
import { Refused } from "./fields";
import { LATER, TeamFrame } from "./team-frame";

/** Lets the Mac app, or the iPhone app, in as whoever is signed in here. It asks: any page could have opened this one. */
export function MacSignIn({ name, iphone, onAllow, onOther, busy, error }: { name: string; iphone?: boolean; onAllow: () => void; onOther: () => void; busy?: boolean; error?: string }) {
  return (
    <TeamFrame title={`Sign in to the ${iphone ? "iPhone" : "Mac"} app?`}>
      <div className="w-full space-y-1">
        <Button type="button" variant="casuroDark" onClick={onAllow} disabled={busy} className="w-full rounded-lg">
          <span className="truncate">{busy ? "One moment" : `Continue as ${name}`}</span>
        </Button>
        <Refused>{error}</Refused>
        <button type="button" disabled={busy} onClick={onOther} className={LATER}>
          Someone else
        </button>
      </div>
    </TeamFrame>
  );
}

/** How it ended, once the app has the browser's code. */
export const MacSignInEnd = ({ ok }: { ok: boolean }) => <TeamFrame title={ok ? "You are signed in to the app" : "The app could not sign in"}>{null}</TeamFrame>;
