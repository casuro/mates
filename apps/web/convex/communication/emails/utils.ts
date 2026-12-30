import { EMAIL_FROM, UNSUBSCRIBE_EMAIL } from "../../lib/instance";
import { PRODUCT_NAME } from "../../lib/product";
import { ConvexError } from "convex/values";

// Runtime-safe base64 for text content (no Node Buffer dependency)
export function toBase64(text: string): string {
  try {
    // btoa expects binary string; encode to UTF-8 first
    const b = (globalThis as { btoa?: (data: string) => string }).btoa;
    if (typeof b === "function") {
      // Encode to UTF-8 bytes then to binary string
      const bytes = new TextEncoder().encode(text);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
      }
      return b(binary);
    }
  } catch { }

  // Fallback: simple Base64 table encoder
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
  const bytes = new TextEncoder().encode(text);
  let output = "";
  let i = 0;
  while (i < bytes.length) {
    const chr1 = bytes[i++];
    const chr2 = i < bytes.length ? bytes[i++] : NaN;
    const chr3 = i < bytes.length ? bytes[i++] : NaN;

    const enc1 = chr1 >> 2;
    const enc2 = ((chr1 & 3) << 4) | (chr2 >> 4);
    let enc3 = ((chr2 & 15) << 2) | (chr3 >> 6);
    let enc4 = chr3 & 63;

    if (Number.isNaN(chr2)) {
      enc3 = 64;
      enc4 = 64;
    } else if (Number.isNaN(chr3)) {
      enc4 = 64;
    }

    output +=
      chars.charAt(enc1) +
      chars.charAt(enc2) +
      chars.charAt(enc3) +
      chars.charAt(enc4);
  }
  return output;
}

/** Words of a person's own, made safe to put in an email's HTML. */
export const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Simple sleep helper for backoff delays
export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Email sending function using Resend with retry/backoff for 429/5xx
export async function sendEmailWithResend({
  to,
  subject,
  html,
  text,
  attachments,
}: {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{ filename: string; content: string }>;
}) {
  const resendApiKey = process.env.RESEND_API_KEY;

  if (!resendApiKey) {
    throw new ConvexError("RESEND_API_KEY environment variable not set");
  }

  const maxRetries = 5;
  const baseDelayMs = 600; // stay within 2 req/sec limit

  let attempt = 0;
   
  while (true) {
    attempt += 1;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: [to],
        subject,
        html,
        text,
        headers: {
          "X-Mailer": `${PRODUCT_NAME} Application v1.0`,
          ...(UNSUBSCRIBE_EMAIL ? { "List-Unsubscribe": `<mailto:${UNSUBSCRIBE_EMAIL}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {}),
          "X-Priority": "3",
          "X-MSMail-Priority": "Normal",
          Importance: "Normal",
        },
        ...(attachments && attachments.length ? { attachments } : {}),
      }),
    });

    if (response.ok) {
      const result = await response.json();
      return result;
    }

    const status = response.status;
    const errorText = await response.text();
    const isRetryable = status === 429 || (status >= 500 && status < 600);

    if (!isRetryable || attempt > maxRetries) {
      console.error("Failed to send email:", {
        status,
        statusText: response.statusText,
        body: errorText,
        attempt,
      });
      throw new ConvexError(
        `Failed to send email: ${status} ${response.statusText}`
      );
    }

    // Compute delay using Retry-After header if present, else exponential backoff with jitter
    const retryAfterHeader = response.headers.get("retry-after");
    let delayMs = baseDelayMs * Math.pow(2, attempt - 1);
    if (retryAfterHeader) {
      const seconds = Number(retryAfterHeader);
      if (!Number.isNaN(seconds)) {
        delayMs = Math.max(baseDelayMs, Math.floor(seconds * 1000));
      } else {
        const date = new Date(retryAfterHeader).getTime();
        if (!Number.isNaN(date)) {
          delayMs = Math.max(baseDelayMs, date - Date.now());
        }
      }
    }
    const jitter = Math.floor(Math.random() * 250);
    delayMs += jitter;

    console.warn(
      `Resend rate limited or server error (status ${status}). Retrying in ${delayMs}ms (attempt ${attempt}/${maxRetries})`
    );
    await sleep(delayMs);
  }
}
