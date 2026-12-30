import { Pressable, StyleSheet } from "react-native";
import Svg, { Rect } from "react-native-svg";
import type { Voice } from "@/lib/mate-chat";
import { useTheme } from "@/lib/theme";

// The button that starts a mate's voice call, beside Send, as the web has
// it (apps/web/src/components/mates/voice-button.tsx). The call itself takes
// the message box's place (call-panel.tsx).

const WAVE = [28, 96, 192, 96, 28]; // the bars, in a 256 box

export function VoiceButton({ voice, disabled }: { voice: Voice; disabled: boolean }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Talk"
      accessibilityHint="Starts a call"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={{ top: 8, bottom: 8, left: 6, right: 4 }}
      onPress={voice.toggle}
      style={[styles.round, { backgroundColor: theme.ink }, disabled && styles.dim]}>
      <Svg width={18} height={18} viewBox="0 0 256 256">
        {WAVE.map((height, i) => (
          <Rect key={i} x={30 + i * 44} y={128 - height / 2} width={20} height={height} rx={10} fill={theme.onInk} />
        ))}
      </Svg>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  round: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  dim: { opacity: 0.4 },
});
