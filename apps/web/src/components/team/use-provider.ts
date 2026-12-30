"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { ProviderDraft, ProviderTest } from "./types";

export const BLANK_PROVIDER: ProviderDraft = { kind: "google", name: "", where: "", clientId: "", secret: "" };

/** What the server said when it refused, or that it did not answer. */
export const refusalOf = (error: unknown): string => (error instanceof ConvexError && typeof error.data === "string" ? error.data : "Something went wrong. Try again.");

/** Sends JSON to one of the session routes. Null, or what went wrong. */
export async function sendSession(path: string, body: unknown): Promise<string | null> {
  const response = await fetch(`/api/session${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (response?.ok) return null;
  return ((await response?.json().catch(() => null)) as { error?: string } | null)?.error ?? "The server did not answer. Try again.";
}

/**
 * The provider as an admin fills it in, and the test of it: a real sign-in in
 * a window of its own, watched here until it is over. `saved` is shown until
 * something is changed.
 */
export function useProvider(saved: ProviderDraft = BLANK_PROVIDER) {
  const [edited, setEdited] = useState<ProviderDraft | null>(null);
  const [testId, setTestId] = useState<Id<"signInFlows"> | null>(null);
  const [starting, setStarting] = useState<ProviderTest>({ state: "idle" });
  const result = useQuery(api.team.provider.testResult, testId ? { id: testId } : "skip");
  const draft = edited ?? saved;
  const test: ProviderTest = testId ? (result ?? { state: "testing" }) : starting;

  const reset = () => {
    setTestId(null);
    setStarting({ state: "idle" });
  };
  const onDraft = (next: ProviderDraft) => {
    setEdited(next);
    reset();
  };
  const onTest = () => {
    // Opened by the click itself, or the browser keeps it shut.
    const page = window.open("", "mates-sign-in-test", "popup,width=520,height=680");
    setTestId(null);
    setStarting({ state: "testing" });
    void fetch("/api/session/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ draft }) })
      .then(async (response) => {
        const answer = (await response.json().catch(() => null)) as { id?: Id<"signInFlows">; url?: string; error?: string } | null;
        if (!response.ok || !answer?.id || !answer.url) throw new Error(answer?.error ?? "The server did not answer. Try again.");
        setTestId(answer.id);
        if (page) page.location.href = answer.url;
        else window.open(answer.url, "_blank");
      })
      .catch((error: unknown) => {
        page?.close();
        setStarting({ state: "failed", why: error instanceof Error ? error.message : "The server did not answer. Try again." });
      });
  };
  return {
    form: { draft, onDraft, test, onTest },
    /** Whether something was changed since it was saved. */
    changed: edited !== null,
    /** The test to save from, once it passed. */
    passed: test.state === "passed" ? (testId ?? undefined) : undefined,
    discard: () => {
      setEdited(null);
      reset();
    },
  };
}
