import type { ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { useTheme } from "@/lib/theme";

// A floating surface: iOS 26's own glass, which is what the header's
// buttons are made of, so the app's floating parts match them. Where the
// system has no glass, the muted fill stands in.
export function Glass({
  style,
  interactive = false,
  frosted = false,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  /** Responds to touch the way a glass control does. */
  interactive?: boolean;
  /** Tinted with the page's own colour, so text on it stays readable over whatever scrolls beneath. */
  frosted?: boolean;
  children?: ReactNode;
}) {
  const theme = useTheme();
  if (isLiquidGlassAvailable()) {
    return (
      <GlassView
        style={style}
        glassEffectStyle="regular"
        isInteractive={interactive}
        tintColor={frosted ? theme.background : undefined}>
        {children}
      </GlassView>
    );
  }
  return <View style={[style, { backgroundColor: theme.muted }]}>{children}</View>;
}
