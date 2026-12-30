"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { CircleNotch } from "@phosphor-icons/react/ssr";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { errorMessage } from "@/components/apps/logic";
import { asAppId, useApp } from "@/components/apps/use-app";
import type { GithubAccount, GithubForApp } from "../../../convex/microApps/github";
import { cn } from "@/lib/utils";
import { PRODUCT_NAME, PRODUCT_NAMES } from "@/lib/site";

// The one Connect GitHub button:
// in the app page's header, the Code tab and the builder's chat alike. A
// click asks for nothing GitHub already knows: signed in and installed on
// one account, the repository is made at once; otherwise a popup signs in
// and installs in one GitHub screen, and only a person whose installations
// cover several accounts picks one, from a small menu on the button.

/** What the platform says about this app and GitHub; null for someone who does not manage it. */
export function useGitHub(appId: string): GithubForApp | null | undefined {
  return useQuery(api.microApps.github.forApp, { appId: asAppId(appId) });
}

/** The pill every header control is drawn as (the page's Settings button). */
const GITHUB_PILL =
  "flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 pr-2.5 pl-2 text-[12px] font-medium text-casuro-dark outline-hidden transition-colors hover:bg-casuro-muted focus-visible:ring-2 focus-visible:ring-casuro-dark/25 disabled:cursor-default disabled:hover:bg-transparent data-[state=open]:bg-casuro-muted";

export function GitHubMark({ className }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a small static logo, as the plugins draw it
  return <img src="/plugins/github.svg" alt="" aria-hidden className={cn("size-3.5 shrink-0", className)} />;
}

/** GitHub's install page signs the person in too, so one popup does both. */
function githubConnectUrl(organizationId: string): string {
  const params = new URLSearchParams({ organizationId, popup: "1", install: "1" });
  return `/api/mates/plugins/github/connect?${params.toString()}`;
}

type PopupResult = { ok: boolean; error?: string };

/** The popup's message, when it is one: `{ type: "casuro:github", ok, error? }`. */
function readPopupMessage(data: unknown): PopupResult | null {
  const message = (data ?? {}) as { type?: unknown; ok?: unknown; error?: unknown };
  if (message.type !== "casuro:github" || typeof message.ok !== "boolean") return null;
  return { ok: message.ok, error: typeof message.error === "string" ? message.error.slice(0, 300) : undefined };
}

/** A centered popup, for GitHub's sign-in and install page. Null when the browser blocked it. */
function openPopup(url: string): Window | null {
  const width = 1020;
  const height = 760;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  return window.open(url, "casuro-github", `popup=yes,width=${width},height=${height},left=${left},top=${top}`);
}

/**
 * The popup's answer: its message from our own origin, or "closed" when
 * the person shuts it first. A message posted just before the popup closes
 * itself can land after the close is seen, so a close waits a moment for it.
 */
function waitForPopup(popup: Window): Promise<PopupResult | "closed"> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (result: PopupResult | "closed") => {
      if (done) return;
      done = true;
      window.removeEventListener("message", heard);
      clearInterval(watch);
      resolve(result);
    };
    const heard = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== popup) return;
      const result = readPopupMessage(event.data);
      if (result) finish(result);
    };
    window.addEventListener("message", heard);
    const watch = setInterval(() => {
      if (popup.closed) setTimeout(() => finish("closed"), 400);
    }, 500);
  });
}

type Phase = { kind: "idle" } | { kind: "signing-in" } | { kind: "connecting" } | { kind: "picking"; accounts: GithubAccount[] };

/** Thrown inside a click's flow to end it quietly: the person closed the popup. */
class Quiet extends Error {}

export function ConnectGitHubButton({ appId, className }: { appId: string; className?: string }) {
  const github = useGitHub(appId);
  const organizationId = useApp(appId)?.app.organizationId;
  const listAccounts = useAction(api.microApps.github.accounts);
  const connectRepo = useAction(api.microApps.github.connect);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // GitHub's page in a popup, until it says it is done.
  const signIn = useCallback(async () => {
    if (!organizationId) throw new Error("The app is still loading. Try again.");
    const popup = openPopup(githubConnectUrl(organizationId));
    if (!popup) throw new Error(`Your browser blocked GitHub's window. Allow pop-ups for ${PRODUCT_NAME} and try again.`);
    setPhase({ kind: "signing-in" });
    const result = await waitForPopup(popup);
    if (result === "closed") throw new Quiet();
    if (!result.ok) throw new Error(result.error || "GitHub did not connect. Try again.");
  }, [organizationId]);

  const connect = useCallback(
    async (account: GithubAccount) => {
      setPhase({ kind: "connecting" });
      const repo = await connectRepo({ appId: asAppId(appId), installationId: account.installationId });
      toast.success("Your code is on GitHub", {
        description: repo.fullName,
        action: { label: "Open", onClick: () => window.open(repo.htmlUrl, "_blank", "noopener,noreferrer") },
      });
    },
    [appId, connectRepo],
  );

  const run = useCallback(
    async (signedIn: boolean) => {
      try {
        if (!signedIn) await signIn();
        setPhase({ kind: "connecting" });
        let { accounts } = await listAccounts({ appId: asAppId(appId) });
        // Signed in, but the app is on no account yet: install it, then look again.
        if (accounts.length === 0) {
          await signIn();
          setPhase({ kind: "connecting" });
          ({ accounts } = await listAccounts({ appId: asAppId(appId) }));
        }
        if (accounts.length === 0) throw new Error(`${PRODUCT_NAMES} GitHub app is not installed on any of your accounts yet.`);
        if (accounts.length > 1) {
          if (live.current) setPhase({ kind: "picking", accounts });
          return;
        }
        await connect(accounts[0]);
      } catch (e) {
        if (!(e instanceof Quiet)) toast.error(errorMessage(e, "Could not put the code on GitHub."));
      }
      if (live.current) setPhase({ kind: "idle" });
    },
    [appId, connect, listAccounts, signIn],
  );

  const pick = async (account: GithubAccount) => {
    try {
      await connect(account);
    } catch (e) {
      toast.error(errorMessage(e, "Could not put the code on GitHub."));
    }
    if (live.current) setPhase({ kind: "idle" });
  };

  if (!github || !github.configured) return null;

  if (github.repo) {
    return (
      <a href={github.repo.htmlUrl} target="_blank" rel="noreferrer" title={github.repo.fullName} className={cn(GITHUB_PILL, className)}>
        <GitHubMark />
        GitHub
      </a>
    );
  }

  const busy = phase.kind === "signing-in" || phase.kind === "connecting";
  const button = (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy}
      onClick={phase.kind === "idle" ? () => void run(github.signedIn) : undefined}
      title="Put the app's code in a private repository in your GitHub"
      className={cn(GITHUB_PILL, className)}
    >
      {busy ? <CircleNotch className="size-3.5 animate-spin text-casuro-dark/60" /> : <GitHubMark />}
      {busy ? "Connecting…" : "Connect GitHub"}
    </button>
  );

  // The menu is there only while an account is to be picked: a menu's
  // trigger takes Enter and Space for itself, and the button's own click
  // starts everything else.
  if (phase.kind !== "picking") return button;
  return (
    <DropdownMenu
      open
      onOpenChange={(open) => {
        if (!open) setPhase({ kind: "idle" });
      }}
    >
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-56 min-w-0 rounded-xl p-1">
        <DropdownMenuLabel className="px-2 pt-1.5 pb-1 text-[12px] font-normal text-casuro-dark/55">
          Put the repository on
        </DropdownMenuLabel>
        {phase.accounts.map((account) => (
            <DropdownMenuItem
              key={account.installationId}
              onSelect={() => void pick(account)}
              className="h-8 cursor-pointer gap-2 rounded-md px-2 text-[13px] text-casuro-dark"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- GitHub's avatar, at 20px */}
              <img
                src={account.avatarUrl}
                alt=""
                aria-hidden
                className={cn("size-5 shrink-0 bg-casuro-muted", account.type === "Organization" ? "rounded-md" : "rounded-full")}
              />
              <span className="min-w-0 flex-1 truncate">{account.login}</span>
              {account.type === "Organization" && <span className="text-[11px] text-casuro-dark/45">Organization</span>}
            </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
