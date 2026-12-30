"use client";

import { MONO_PROVIDERS as MONO, PROVIDER_NAMES, opticalSize, providerLogoPath, providerName } from "@/lib/mate-chat/providers";

// What a provider is called, which marks take an ink, and each mark's
// optical size are shared with the iPhone app (lib/mate-chat/providers);
// exported from here as before.
export { PROVIDER_NAMES, opticalSize, providerName };

// A provider's mark. Some marks ship as a single white or currentColor
// shape, and those are painted through a CSS mask so they take whatever
// ink the card wants; the multicolour ones are drawn as they are.

/** One accent per house, used sparingly: the provider line and the price. */
export const PROVIDER_ACCENT: Record<string, string> = {
  anthropic: "#C96442",
  openai: "#0F766E",
  google: "#1A73E8",
  "x-ai": "var(--color-casuro-dark)",
  moonshotai: "#027AFF",
  "z-ai": "#3859FF",
  qwen: "#7C3AED",
  meta: "#0081FB",
  mistralai: "#EA580C",
  deepseek: "#4D6BFE",
  inception: "#D97706",
};

export function providerAccent(provider: string): string {
  return PROVIDER_ACCENT[provider] ?? "color-mix(in srgb, var(--color-casuro-dark) 80%, transparent)";
}

export function ProviderLogo({
  provider,
  size = 48,
  ink = "var(--color-casuro-dark)",
  plain = false,
  className,
}: {
  provider: string;
  size?: number;
  /** Colour for the single-shape marks. */
  ink?: string;
  /**
   * Draw a single-shape mark as the picture it is, in its own dark ink,
   * with no CSS mask: for a mark on a ground that is always light. WebKit
   * (every browser on an iPhone) does not paint a masked element inside an
   * SVG foreignObject, which is where the charts put these marks.
   */
  plain?: boolean;
  className?: string;
}) {
  const src = providerLogoPath(provider);
  if (!src) {
    return (
      <span
        className={className}
        style={{
          width: size,
          height: size,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: size / 4,
          background: "color-mix(in srgb, var(--color-casuro-dark) 10%, transparent)",
          color: "var(--color-casuro-dark)",
          fontSize: size * 0.62,
          lineHeight: 1,
          fontWeight: 600,
        }}
      >
        {providerName(provider).replace(/[^\p{L}\p{N}]/gu, "").slice(0, 1).toUpperCase()}
      </span>
    );
  }
  if (MONO.has(provider) && !plain) {
    return (
      <span
        role="img"
        aria-label={providerName(provider)}
        className={className}
        style={{
          width: size,
          height: size,
          display: "inline-block",
          background: ink,
          WebkitMaskImage: `url(${src})`,
          maskImage: `url(${src})`,
          WebkitMaskRepeat: "no-repeat",
          maskRepeat: "no-repeat",
          WebkitMaskPosition: "center",
          maskPosition: "center",
          WebkitMaskSize: "contain",
          maskSize: "contain",
        }}
      />
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={providerName(provider)} width={size} height={size} className={className} style={{ objectFit: "contain" }} />;
}
