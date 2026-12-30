import Image from "next/image";
import { Key } from "@phosphor-icons/react/ssr";
import { cn } from "@/lib/utils";
import type { ProviderDraft, ProviderKind } from "./types";

type Known = {
  name: string;
  /** The one field that says which tenant it is; Google needs none. */
  where?: { label: string; placeholder: string };
};

export const PROVIDERS: Record<ProviderKind, Known> = {
  google: { name: "Google" },
  microsoft: { name: "Microsoft", where: { label: "Tenant ID", placeholder: "00000000-0000-0000-0000-000000000000" } },
  okta: { name: "Okta", where: { label: "Okta domain", placeholder: "acme.okta.com" } },
  oidc: { name: "Other", where: { label: "Issuer", placeholder: "https://id.example.com" } },
};

export const PROVIDER_KINDS = Object.keys(PROVIDERS) as ProviderKind[];

export const providerName = ({ kind, name }: Pick<ProviderDraft, "kind" | "name">) => (kind === "oidc" ? name.trim() || "your account" : PROVIDERS[kind].name);

export function ProviderMark({ kind, className }: { kind: ProviderKind; className?: string }) {
  const size = cn("size-4 shrink-0", className);
  if (kind === "google") return <Image src="/providers/google.svg" alt="" width={16} height={16} className={size} />;
  if (kind === "microsoft")
    return (
      <svg viewBox="0 0 16 16" aria-hidden className={size}>
        <path fill="#f25022" d="M0 0h7.6v7.6H0z" />
        <path fill="#7fba00" d="M8.4 0H16v7.6H8.4z" />
        <path fill="#00a4ef" d="M0 8.4h7.6V16H0z" />
        <path fill="#ffb900" d="M8.4 8.4H16V16H8.4z" />
      </svg>
    );
  if (kind === "okta")
    return (
      <svg viewBox="0 0 16 16" aria-hidden className={size}>
        <circle cx="8" cy="8" r="5.75" fill="none" stroke="currentColor" strokeWidth="4.5" />
      </svg>
    );
  return <Key aria-hidden className={size} />;
}
