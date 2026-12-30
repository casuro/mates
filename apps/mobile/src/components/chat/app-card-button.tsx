import { Linking, Pressable, StyleSheet, Text } from "react-native";
import { ConvexError } from "convex/values";
import { font, radius, useTheme } from "@/lib/theme";

// What the parts of an app's card share: its small dark pill (the web's
// size="sm" casuroDark button), the way out to a browser, and what went
// wrong in words.

export function CardButton({
  label,
  onPress,
  disabled = false,
  tall = false,
  role = "button",
  accessibilityLabel,
}: {
  label: string;
  onPress(): void;
  disabled?: boolean;
  /** As high as the field it stands beside. */
  tall?: boolean;
  role?: "button" | "link";
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={tall ? undefined : 6}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        tall && styles.tall,
        { backgroundColor: theme.ink },
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}>
      <Text numberOfLines={1} style={[styles.label, { color: theme.onInk }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Opens an address in the person's own browser, where they are signed in. */
export function openOutside(url: string): void {
  void Linking.openURL(url).catch(() => undefined);
}

/** A refusal in the server's own words, else ours. */
export function problem(error: unknown, fallback: string): string {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : fallback;
}

const styles = StyleSheet.create({
  button: { minHeight: 34, paddingHorizontal: 14, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
  tall: { minHeight: 44, paddingHorizontal: 18 },
  label: { fontFamily: font.medium, fontSize: 14, lineHeight: 20 },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.4 },
});
