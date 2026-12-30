"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { appConversationUrl } from "./app-builder-chat";

// The builder's sandbox lives a short while after its last use
// (BUILDER_SANDBOX_TTL_MS in Flue, 15 minutes). While the owner has the
// preview in view the page beats more often than that, so it never stops
// under them; once they leave or hide the tab the beats stop and the
// sandbox stops on its own a little later. Coming back wakes it again.
const BEAT_MS = 4 * 60 * 1000;
// Away longer than this, the sandbox may have stopped: the frame waits for
// the wake instead of showing the gateway's "asleep" page in the meantime.
const MAY_HAVE_STOPPED_MS = 10 * 60 * 1000;

// The sandbox lives 15 minutes past its last wake or turn, each of which
// stamps the session. One stamped more recently than this is taken to be
// running still: the preview is shown at once, and the wake that confirms
// it (a second or two, most of it reaching the sandbox) runs behind it.
const TRUSTED_RUNNING_MS = 12 * 60 * 1000;

export type PreviewWakePhase = "waking" | "ready" | "failed";

interface WakeAnswer {
  state?: "design" | "running" | "started";
  error?: string;
}

/**
 * Keeps an app builder's preview running while the page shows it. `reloads`
 * goes up when a beat had to start the preview, so the frame is reloaded
 * onto the new server.
 */
export function usePreviewWake(
  sessionId: string | null,
  enabled: boolean,
  // When the session's sandbox was last woken or worked in (the session's
  // updatedAt while it has a preview address), or null when it has none.
  lastSeenAt: number | null = null,
) {
  const [phase, setPhase] = useState<PreviewWakePhase>("waking");
  const [reloads, setReloads] = useState(0);
  const lastAwake = useRef(0);
  const inFlight = useRef(false);
  // Read when a wake starts, not a reason to start one.
  const seen = useRef(lastSeenAt);
  useEffect(() => {
    seen.current = lastSeenAt;
  }, [lastSeenAt]);

  const beat = useCallback(
    async (showWaking: boolean) => {
      if (!sessionId || inFlight.current) return;
      inFlight.current = true;
      // A sandbox seen moments ago is shown without waiting to be told it
      // is up. Should it have stopped all the same, the wake answers
      // "started" and the frame is reloaded onto the new one.
      const trusted = showWaking && seen.current !== null && Date.now() - seen.current < TRUSTED_RUNNING_MS;
      if (trusted) setPhase("ready");
      else if (showWaking) setPhase("waking");
      try {
        const res = await fetch(`${appConversationUrl(sessionId)}/preview`, { method: "POST" });
        const body = (await res.json().catch(() => ({}))) as WakeAnswer;
        if (!res.ok || !body.state) throw new Error(body.error ?? `HTTP ${res.status}`);
        lastAwake.current = Date.now();
        if (body.state === "started") setReloads((n) => n + 1);
        setPhase("ready");
      } catch {
        // A failed beat while the preview shows leaves it be; the next one
        // tries again. Only a wake the owner is waiting on says it failed.
        if (showWaking && !trusted) setPhase("failed");
      } finally {
        inFlight.current = false;
      }
    },
    [sessionId],
  );

  useEffect(() => {
    if (!enabled || !sessionId) return;
    const visible = () => document.visibilityState === "visible";
    if (visible()) void beat(Date.now() - lastAwake.current > MAY_HAVE_STOPPED_MS);
    const timer = window.setInterval(() => {
      if (visible()) void beat(false);
    }, BEAT_MS);
    const onVisibility = () => {
      if (visible()) void beat(Date.now() - lastAwake.current > MAY_HAVE_STOPPED_MS);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, sessionId, beat]);

  return { phase, reloads, retry: () => void beat(true) };
}
