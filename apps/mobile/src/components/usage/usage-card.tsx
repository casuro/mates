import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { font, space, useTheme } from "@/lib/theme";

// The card both figures at the head of Usage are drawn on: what it counts
// with something beside it, the figure with a word on it, and a bar of the
// same share. The web's (apps/web/src/app/settings/usage/my-usage.tsx).

export function UsageCard({
  label,
  aside,
  figure,
  detail,
  share,
  color,
}: {
  label: string;
  aside?: ReactNode;
  figure: string;
  detail: string;
  /** What the bar fills, out of a hundred; null has no bar. */
  share: number | null;
  color: string;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: theme.background, borderColor: theme.hairline }]}>
      <View style={styles.head}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.6} style={[styles.label, { color: theme.inkSoft }]}>
          {label}
        </Text>
        {aside}
      </View>
      <View style={styles.main}>
        <Text maxFontSizeMultiplier={1.6} style={[styles.figure, { color: theme.ink }]}>
          {figure}
        </Text>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.6} style={[styles.detail, { color: theme.inkSoft }]}>
          {detail}
        </Text>
      </View>
      {share === null ? null : (
        <View style={[styles.track, { backgroundColor: theme.muted }]}>
          <View style={[styles.fill, { width: `${Math.min(100, Math.max(0, share))}%`, backgroundColor: color }]} />
        </View>
      )}
    </View>
  );
}

/** The card's shape while its numbers are on their way. */
export function UsageCardGhost() {
  const theme = useTheme();
  return <View accessible accessibilityLabel="Loading" style={[styles.ghost, { backgroundColor: theme.muted }]} />;
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: space.lg },
  ghost: { height: 108, borderRadius: 12 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md, minHeight: 20 },
  label: { flexShrink: 1, fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  main: { flexDirection: "row", alignItems: "baseline", gap: 10, marginTop: space.xs },
  figure: { fontFamily: font.medium, fontSize: 28, lineHeight: 34, letterSpacing: -0.5, fontVariant: ["tabular-nums"] },
  detail: { flex: 1, fontFamily: font.regular, fontSize: 15, lineHeight: 20, fontVariant: ["tabular-nums"] },
  track: { height: 6, marginTop: space.md, borderRadius: 3, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 3 },
});
