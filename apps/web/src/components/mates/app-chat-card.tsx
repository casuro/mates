"use client";

import { useState } from "react";
import Link from "next/link";
import { makeAssistantDataUI, type ThreadMessageLike } from "@assistant-ui/react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { asAppId } from "@/components/apps/use-app";
import { errorMessage } from "@/components/apps/logic";
import { ConnectGitHubButton } from "@/components/apps/github-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { appCardPlaces, appCardStatus, askedForGitHub, type Tone } from "@/lib/mate-chat/app-cards";
import { cn } from "@/lib/utils";
import { AppChatPreview } from "./app-chat-preview";

// An app in a mate's chat: what it looks like, how it is
// coming along and the way in, live, where the mate worked on it. Drawn
// whether or not the mate's working is shown: it is for the owner. A key
// the app is missing is typed here and goes straight to Casuro, so it never
// becomes part of the conversation.

interface AppCardData {
  appId: string;
  /** The mate was asked to connect GitHub: the button to press is on the card. */
  github?: boolean;
}

type AppCard = NonNullable<ReturnType<typeof useAppCard>>;

function useAppCard(appId: string) {
  return useQuery(api.microApps.forMates.card, { appId: asAppId(appId) });
}

const TONE_DOT: Record<Tone, string> = {
  busy: "bg-casuro-blue motion-safe:animate-pulse",
  good: "bg-casuro-green",
  bad: "bg-casuro-orange",
  quiet: "bg-casuro-dark/30",
};

/** One key the app needs, typed into the page and saved without the mate seeing it. */
function KeyField({ appId, missing }: { appId: string; missing: AppCard["missingKeys"][number] }) {
  const setSecret = useMutation(api.microApps.secrets.setSecret);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  // A key with no declared service is readable inside the preview: the
  // Secrets page explains that and takes a test value for it.
  if (!missing.sentTo) {
    return (
      <Link href={`/apps/${appId}/secrets`} className="text-[12px] text-casuro-dark underline decoration-casuro-dark/25 underline-offset-2 hover:decoration-casuro-dark/60">
        Add {missing.name} in Secrets
      </Link>
    );
  }
  const save = async () => {
    const clean = value.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      for (const space of ["preview", "live"] as const) {
        if (!missing[space]) await setSecret({ appId: asAppId(appId), space, name: missing.name, value: clean, sentTo: missing.sentTo });
      }
      setValue("");
      toast.success(`${missing.name} saved`);
    } catch (e) {
      toast.error(errorMessage(e, "Could not save it."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label htmlFor={`key-${appId}-${missing.name}`} className="block text-[12px] leading-[18px] text-casuro-dark/70">
        <span className="font-medium text-casuro-dark">{missing.name}</span>
        {missing.description ? `: ${missing.description}` : ""}
      </label>
      <div className="mt-1 flex gap-2">
        <Input
          id={`key-${appId}-${missing.name}`}
          type="password"
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={missing.givenFor ? `Now sent to ${missing.sentTo}, not ${missing.givenFor}` : `Sent only to ${missing.sentTo}`}
          className="h-8 min-w-0 flex-1 bg-background text-[13px]"
        />
        <Button type="submit" size="sm" disabled={busy || !value.trim()}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** Setting the app up failed: another try, from here. What was asked for is kept and is built once it works. */
function RetrySetup({ appId }: { appId: string }) {
  const retry = useMutation(api.microApps.apps.retrySetup);
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    try {
      await retry({ appId: asAppId(appId) });
    } catch (e) {
      toast.error(errorMessage(e, "Could not retry."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="casuroDark" onClick={() => void again()} disabled={busy}>
      {busy ? "Trying…" : "Try again"}
    </Button>
  );
}

export function AppCardView({ data }: { data: AppCardData }) {
  const app = useAppCard(data.appId);
  // Deleted since, or no longer the owner's: the words around it still stand.
  if (!app) return null;
  return <AppCardFace app={app} data={data} />;
}

export function AppCardFace({ app, data }: { app: AppCard; data: AppCardData }) {
  const { words, tone } = appCardStatus(app);
  const page = `/apps/${data.appId}`;
  const live = app.url && app.status === "live" ? app.url : null;
  const failedSetup = Boolean(app.setupError) && !app.built && tone === "bad" && !app.takenDown;
  return (
    <div className="mt-4 mb-2 w-full max-w-[440px] rounded-2xl bg-casuro-muted p-1.5">
      <Link
        href={page}
        aria-label={`Open ${app.name}`}
        className="group block rounded-xl outline-hidden focus-visible:ring-2 focus-visible:ring-casuro-dark/25"
      >
        <AppChatPreview name={app.name} address={live} coverUrl={app.coverUrl} state={tone === "busy" ? "making" : tone === "bad" ? "stopped" : "still"} />
      </Link>
      <div className="flex items-center gap-3 px-2 pt-2.5 pb-1.5">
        <div className="min-w-0 flex-1" aria-live="polite">
          <div className="truncate text-[14px] leading-5 font-medium text-casuro-dark">{app.name}</div>
          <div className="flex items-center gap-1.5 text-[12px] leading-[18px] text-casuro-dark/60">
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone])} />
            <span className="min-w-0 truncate">{tone === "busy" ? <ShimmerText>{words}</ShimmerText> : words}</span>
          </div>
        </div>
        {failedSetup ? <RetrySetup appId={data.appId} /> : null}
        {live ? (
          <Button asChild size="sm" variant="casuroDark">
            <a href={live} target="_blank" rel="noreferrer">
              Open
            </a>
          </Button>
        ) : app.built ? (
          <Button asChild size="sm" variant="casuroDark">
            <Link href={page}>Try it</Link>
          </Button>
        ) : null}
      </div>
      {app.missingKeys.length > 0 || data.github ? (
        <div className="space-y-3 px-2 pt-1 pb-2">
          {app.missingKeys.map((missing) => (
            <KeyField key={missing.name} appId={data.appId} missing={missing} />
          ))}
          {data.github ? <ConnectGitHubButton appId={data.appId} className="w-fit border-transparent bg-background hover:bg-background/70" /> : null}
        </div>
      ) : null}
    </div>
  );
}

export const AppChatCard = makeAssistantDataUI<AppCardData>({
  name: "app",
  render: function AppCardPart({ data }) {
    return <AppCardView data={data} />;
  },
});

/** The mate's thread with each app's card under the last reply that dealt with it. */
export function withAppCards(list: ThreadMessageLike[]): ThreadMessageLike[] {
  const places = appCardPlaces(list as Parameters<typeof appCardPlaces>[0]);
  if (places.size === 0) return list;
  return list.map((message, i) => {
    const apps = places.get(i);
    if (!apps || typeof message.content === "string") return message;
    const github = askedForGitHub(message.content as Parameters<typeof askedForGitHub>[0]);
    return {
      ...message,
      content: [...message.content, ...apps.map((appId) => ({ type: "data-app" as const, data: { appId, ...(github ? { github } : {}) } }))],
    };
  });
}
