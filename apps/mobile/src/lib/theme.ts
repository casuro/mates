import { useColorScheme } from "react-native";

// Casuro's own tokens (apps/web/src/app/globals.css, the casuro-* colours):
// white chrome, the cool gray muted fill, one fill or hairline per surface,
// colour kept for meaning.

const light = {
  background: "#ffffff",
  ink: "#10121a",
  inkSoft: "rgba(16, 18, 26, 0.6)",
  inkFaint: "rgba(16, 18, 26, 0.4)",
  muted: "#f0f4f9",
  mutedPressed: "#e6ecf3",
  hairline: "#ebebeb",
  onInk: "#ffffff",
  positive: "#009262",
  onPositive: "#ffffff",
  ring: "rgba(0, 0, 0, 0.08)",
  ringFocus: "rgba(0, 0, 0, 0.2)",
  danger: "#d64545",
  link: "#1676d8",
  warning: "#feb300",
  warningFill: "rgba(254, 179, 0, 0.15)",
};

const dark: typeof light = {
  background: "#252525",
  ink: "#fcfcfc",
  inkSoft: "rgba(252, 252, 252, 0.7)",
  inkFaint: "rgba(252, 252, 252, 0.45)",
  muted: "#343434",
  mutedPressed: "#444444",
  hairline: "rgba(255, 255, 255, 0.1)",
  onInk: "#252525",
  positive: "#009262",
  onPositive: "#ffffff",
  ring: "rgba(255, 255, 255, 0.1)",
  ringFocus: "rgba(255, 255, 255, 0.25)",
  danger: "#ff8066",
  link: "#7ecbd9",
  warning: "#feb300",
  warningFill: "rgba(254, 179, 0, 0.18)",
};

export type Theme = typeof light;

export function useTheme(): Theme {
  return useColorScheme() === "dark" ? dark : light;
}

// Funnel Sans, the web app's typeface, loaded in the root layout.
export const font = {
  regular: "FunnelSans_400Regular",
  medium: "FunnelSans_500Medium",
  semibold: "FunnelSans_600SemiBold",
  /** The website's display face (apps/www --font-display), for a headline. */
  display: "SchibstedGrotesk_500Medium",
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, page: 16 } as const;

export const radius = { sm: 10, md: 14, card: 24, pill: 999 } as const;
