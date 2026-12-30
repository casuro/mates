import disposableDomains from "disposable-email-domains";

const disposableSet = new Set(disposableDomains as readonly string[]);

// Curated list of consumer/free email providers. Not exhaustive — anything not
// here is treated as a real work domain (intentional: Google Workspace tenants
// on custom domains classify as `ok`).
const freeProviders = new Set<string>([
  // global / English-speaking
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.co.in",
  "yahoo.fr",
  "yahoo.de",
  "yahoo.es",
  "yahoo.it",
  "yahoo.com.br",
  "ymail.com",
  "rocketmail.com",
  "hotmail.com",
  "hotmail.co.uk",
  "hotmail.fr",
  "hotmail.de",
  "hotmail.es",
  "hotmail.it",
  "live.com",
  "live.co.uk",
  "live.fr",
  "live.de",
  "outlook.com",
  "outlook.co.uk",
  "outlook.fr",
  "outlook.de",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "aim.com",
  "protonmail.com",
  "proton.me",
  "pm.me",
  "tutanota.com",
  "tutanota.de",
  "tutamail.com",
  "tuta.io",
  "zoho.com",
  "gmx.com",
  "gmx.net",
  "gmx.de",
  "gmx.at",
  "gmx.ch",
  "mail.com",
  "mail.ru",
  "fastmail.com",
  "fastmail.fm",
  "hey.com",
  "duck.com",
  "skiff.com",
  // international consumer
  "yandex.com",
  "yandex.ru",
  "qq.com",
  "163.com",
  "126.com",
  "sina.com",
  "naver.com",
  "daum.net",
  "hanmail.net",
  "rediffmail.com",
  "inbox.lv",
  "inbox.ru",
  "bk.ru",
  "list.ru",
  "uol.com.br",
  "bol.com.br",
  "terra.com.br",
  "free.fr",
  "orange.fr",
  "wanadoo.fr",
  "laposte.net",
  "libero.it",
  "virgilio.it",
  "tin.it",
  "web.de",
  "t-online.de",
  "freenet.de",
]);

export type EmailClassification = {
  isWorkEmail: boolean;
  reason: "ok" | "free" | "disposable" | "invalid";
};

/**
 * Whose mail an address is: a company's own domain, or one anybody can get.
 *
 * - `free` — consumer providers (gmail, yahoo, outlook, etc.).
 * - `disposable` — burner / temp-mail providers from `disposable-email-domains`.
 * - `invalid` — no domain or malformed input.
 * - `ok` — anything else; treated as a real work domain.
 *
 * Google Workspace on a custom domain (e.g. `jane@acme.com`) classifies as `ok`
 * because the domain isn't gmail.com. Intentional — we filter by domain, not by
 * mail-server provider.
 */
export function classifyEmail(email: string): EmailClassification {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf("@");
  if (at === -1 || at === lower.length - 1) {
    return { isWorkEmail: false, reason: "invalid" };
  }
  const domain = lower.slice(at + 1);

  if (disposableSet.has(domain)) {
    return { isWorkEmail: false, reason: "disposable" };
  }
  if (freeProviders.has(domain)) {
    return { isWorkEmail: false, reason: "free" };
  }
  return { isWorkEmail: true, reason: "ok" };
}
