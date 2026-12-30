// The few pages the gateway answers itself. Self-contained HTML, no
// external assets, so they render whatever state the app is in.

import { FOOTER_HTML, PRODUCT_NAME } from "./mark";

const STYLE = `
:root{color-scheme:light dark;--bg:#fafaf9;--fg:#1c1917;--muted:#78716c;--line:#e7e5e4}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--fg:#f5f5f4;--muted:#a8a29e;--line:#292524}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;
background:var(--bg);color:var(--fg);font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:420px;width:100%}
h1{font-size:22px;line-height:1.3;margin:0 0 8px;font-weight:600}
p{margin:0 0 12px;color:var(--muted)}
a{color:inherit}
footer{margin-top:32px;padding-top:12px;border-top:1px solid var(--line);font-size:13px;color:var(--muted)}
`;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function page(status: number, title: string, body: string, extraHeaders?: Record<string, string>): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}${FOOTER_HTML}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...extraHeaders,
    },
  });
}

export function notFoundPage(): Response {
  return page(404, "Not found", `<h1>There is no app here</h1><p>Check the address, or ask whoever sent it for a new link.</p>`);
}

export function pausedPage(slug: string): Response {
  return page(
    503,
    "This app is paused",
    `<h1>This app is paused</h1><p>${escapeHtml(slug)} has been paused by the people who run it. Try again later.</p>`,
    { "retry-after": "300" },
  );
}

export function unavailablePage(): Response {
  return page(502, "This app is not answering", `<h1>This app is not answering</h1><p>It may be starting up. Try again in a moment.</p>`);
}

// The builder's sandbox stops a while after its builder page is closed,
// and the preview has nothing behind it until the page is opened again.
export function previewAsleepPage(): Response {
  return page(
    502,
    "The preview is asleep",
    `<h1>The preview is asleep</h1><p>It stops a while after the app's builder is closed, and starts again when you open the builder.</p>`,
  );
}

export function aboutPage(name: string, releaseNumber: number | null): Response {
  const release = releaseNumber ? `<p>Version ${releaseNumber}.</p>` : "";
  return page(
    200,
    `About ${name}`,
    `<h1>${escapeHtml(name)}</h1><p>An app built with ${PRODUCT_NAME}. ${PRODUCT_NAME} runs it and signs its visitors in; the people who built it decide what it shows.</p>${release}<p><a href="/_casuro/report">Report this app</a></p>`,
  );
}

const FIELD =
  "display:block;width:100%;box-sizing:border-box;margin:6px 0 14px;padding:9px 10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit";

/** The form a visitor reports an app with (POST to the same address). */
export function reportPage(name: string): Response {
  const option = (value: string, label: string) => `<option value="${value}">${label}</option>`;
  return page(
    200,
    `Report ${name}`,
    `<h1>Report this app</h1><p>Tell ${PRODUCT_NAME} what is wrong with ${escapeHtml(name)}. A person reads every report.</p>
<form method="post" action="/_casuro/report">
<label>What is wrong<select name="reason" required style="${FIELD}">${option("phishing", "It imitates another site or asks for passwords or card details")}${option("spam", "It is spam or a scam")}${option("illegal", "It shows something illegal or harmful")}${option("other", "Something else")}</select></label>
<label>Details (optional)<textarea name="details" rows="4" maxlength="2000" style="${FIELD}"></textarea></label>
<label>Your email, if we may write back (optional)<input name="contact" type="email" maxlength="200" style="${FIELD}"></label>
<button type="submit" style="padding:9px 16px;border:0;border-radius:999px;background:var(--fg);color:var(--bg);font:inherit;cursor:pointer">Send the report</button>
</form>`,
  );
}

export function reportSentPage(): Response {
  return page(200, "Report sent", `<h1>Thank you</h1><p>Your report was sent to ${PRODUCT_NAME}. A person will look at it.</p>`);
}

export function takenDownPage(name: string): Response {
  return page(
    451,
    "This app was taken down",
    `<h1>This app was taken down</h1><p>${escapeHtml(name)} was taken down by ${PRODUCT_NAME} after a report.</p>`,
  );
}

export function tooManyRequestsPage(): Response {
  return page(
    429,
    "Too many requests",
    `<h1>Too many requests</h1><p>Wait a minute, then try again.</p>`,
    { "retry-after": "60" },
  );
}

/** An anonymous change sent before the page's human check finished, or without it. */
export function humanCheckPage(): Response {
  return page(
    403,
    "Please try again",
    `<h1>Please try again</h1><p>This app checks that changes come from a person. Reload the page, wait a moment, and send it again.</p>`,
  );
}

export function signInFailedPage(retryUrl: string, extraHeaders?: Record<string, string>): Response {
  return page(
    400,
    "Sign-in did not work",
    `<h1>Sign-in did not work</h1><p>The link may have expired, been used already, or been opened in another browser.</p><p><a href="${escapeHtml(retryUrl)}">Sign in again</a></p>`,
    extraHeaders,
  );
}

export function signedOutPage(signInUrl: string, extraHeaders: Record<string, string>): Response {
  return page(
    200,
    "Signed out",
    `<h1>You are signed out</h1><p><a href="${escapeHtml(signInUrl)}">Sign in again</a></p>`,
    extraHeaders,
  );
}

export function crossSiteWritePage(): Response {
  return page(
    403,
    "Not allowed from another site",
    `<h1>Not allowed from another site</h1><p>This app only takes changes sent from its own pages.</p>`,
  );
}
