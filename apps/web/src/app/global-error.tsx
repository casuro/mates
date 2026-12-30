"use client";

import { useEffect, useState } from "react";
import { SITE_NAME, SUPPORT_EMAIL } from "@/lib/site";

/**
 * Root-level error boundary.
 *
 * Next.js renders this only when an error is thrown in the root layout or
 * above every in-app error boundary (e.g. inside the App Router itself). Those
 * errors otherwise surface as the raw, unbranded "Application error: a
 * client-side exception has occurred" page, which is exactly what a
 * production React #310 in the router produced here.
 *
 * Because it replaces the root layout, it must render its own <html>/<body>
 * and cannot rely on globals.css / Tailwind / shared components being loaded,
 * so everything here is intentionally self-contained with inline styles.
 *
 * Many root errors (like the transient router crash) are gone on the very next
 * render, so we auto-recover once. A sessionStorage timestamp guards against an
 * infinite reload loop if the error is actually persistent.
 */

const RETRY_KEY = "casuro_global_error_retry_at";
const RETRY_COOLDOWN_MS = 20_000;

// The sign-in pages' colours (globals.css is not here): the computer's light
// or dark, unless the person picked one, which next-themes keeps as `theme`.
const LIGHT_INKS = "--ground:#f0f4f9;--ink:#10121a;--on-ink:#ffffff;--quiet:#6b6f78;color-scheme:light;";
const DARK_INKS = "--ground:#1c1f27;--ink:#e8ebf1;--on-ink:#111318;--quiet:#9a9ea8;color-scheme:dark;";
const THEME = `:root{${LIGHT_INKS}}@media (prefers-color-scheme:dark){:root{${DARK_INKS}}}:root[data-theme=light]{${LIGHT_INKS}}:root[data-theme=dark]{${DARK_INKS}}`;

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  // `attempted` is true when we've already used up the automatic retry for this
  // burst of errors, so we should show the manual recovery UI instead of
  // silently reloading again.
  const [attempted, setAttempted] = useState(true);

  useEffect(() => {
    try {
      const picked = localStorage.getItem("theme");
      if (picked === "light" || picked === "dark") document.documentElement.dataset.theme = picked;
    } catch {
      // localStorage may be unavailable; the computer's setting stands.
    }
  }, []);

  useEffect(() => {
    // Surface the error for logging/monitoring.
    console.error("[GlobalError]", error);

    let recentlyRetried = false;
    try {
      const last = Number(sessionStorage.getItem(RETRY_KEY) || 0);
      recentlyRetried = Date.now() - last < RETRY_COOLDOWN_MS;
    } catch {
      // sessionStorage may be unavailable; fall through to manual recovery.
      recentlyRetried = true;
    }

    // Already retried: the manual recovery UI is what is showing.
    if (recentlyRetried) return;

    // First error in a while, so try to recover automatically, once.
    try {
      sessionStorage.setItem(RETRY_KEY, String(Date.now()));
    } catch {
      // ignore
    }
    reset();
  }, [error, reset]);

  const button: React.CSSProperties = {
    width: "100%",
    height: 36,
    borderRadius: 8,
    border: "none",
    font: "inherit",
    cursor: "pointer",
  };

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{SITE_NAME}</title>
        <style dangerouslySetInnerHTML={{ __html: THEME }} />
      </head>
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          background: "var(--ground)",
          color: "var(--ink)",
          fontFamily:
            '"Funnel Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
          fontSize: 14,
          WebkitFontSmoothing: "antialiased",
        }}
      >
        <main style={{ width: 260, padding: "40px 0", textAlign: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/mates-icon.png" alt="" width={64} height={64} style={{ display: "block", margin: "0 auto", borderRadius: "22%" }} />
          <h1 style={{ fontSize: 19, lineHeight: "24px", fontWeight: 500, letterSpacing: "-0.01em", margin: "12px 0 20px" }}>
            {attempted ? "Something went wrong" : "One moment"}
          </h1>

          <button
            type="button"
            onClick={() => {
              try {
                sessionStorage.removeItem(RETRY_KEY);
              } catch {
                // ignore
              }
              setAttempted(true);
              reset();
            }}
            style={{ ...button, background: "var(--ink)", color: "var(--on-ink)", fontWeight: 500 }}
          >
            Try again
          </button>
          <button
            type="button"
            onClick={() => window.location.assign("/")}
            style={{ ...button, marginTop: 4, background: "transparent", color: "var(--quiet)", fontSize: 13 }}
          >
            Reload the app
          </button>

          <p style={{ fontSize: 13, lineHeight: "20px", color: "var(--quiet)", margin: "20px 0 0" }}>
            {SUPPORT_EMAIL ? (
              <a href={`mailto:${SUPPORT_EMAIL}`} style={{ display: "block", color: "inherit" }}>
                {SUPPORT_EMAIL}
              </a>
            ) : null}
            {error?.digest ? `Reference: ${error.digest}` : null}
          </p>
        </main>
      </body>
    </html>
  );
}
