import { ActivityIndicator, Pressable, StyleSheet, Text } from "react-native";
import { font, radius, space, useTheme } from "@/lib/theme";

// The app's one button: the dark pill the web uses for its main action
// (bg-casuro-dark, rounded-full), or a quiet muted one beside it.
export function Button({
  label,
  onPress,
  kind = "primary",
  busy = false,
  disabled = false,
}: {
  label: string;
  onPress(): void;
  kind?: "primary" | "quiet";
  busy?: boolean;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const primary = kind === "primary";
  const ink = primary ? theme.onInk : theme.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: primary ? theme.ink : pressed ? theme.mutedPressed : theme.muted },
        primary && pressed && styles.pressed,
        disabled && styles.disabled,
      ]}>
      {busy ? <ActivityIndicator color={ink} /> : <Text style={[styles.label, { color: ink }]}>{label}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    paddingHorizontal: space.xl,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { fontFamily: font.medium, fontSize: 16 },
  pressed: { opacity: 0.9 },
  disabled: { opacity: 0.5 },
});
