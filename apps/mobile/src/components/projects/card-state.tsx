import { StyleSheet, Text, View } from "react-native";
import { ranFor, stateLine, type Card } from "@/lib/projects";
import { font, space, useTheme } from "@/lib/theme";
import { useNow } from "@/lib/use-projects";

function Running({ from }: { from: number }) {
  const theme = useTheme();
  const now = useNow(1_000);
  return <Text style={[styles.time, { color: theme.inkSoft }]}>{ranFor(now - from)}</Text>;
}

/** How a mate or an agent is getting on with a card, in the web's words (board-view.ts). `whole`: every word of the question or the reason. */
export function CardState({ card, whole = false }: { card: Card; whole?: boolean }) {
  const theme = useTheme();
  const line = stateLine(card);
  if (!line) return null;
  const dot = { quiet: theme.inkFaint, working: theme.link, waiting: theme.warning, failed: theme.danger }[line.tone];
  return (
    <View style={styles.state}>
      <View style={styles.line}>
        <View style={[styles.dot, { backgroundColor: dot }]} />
        <Text style={[styles.label, { color: line.tone === "failed" ? theme.danger : theme.ink }]}>{line.label}</Text>
        {line.tone === "working" && card.work?.startedAt ? <Running from={card.work.startedAt} /> : null}
      </View>
      {line.detail ? (
        <Text selectable={whole} numberOfLines={whole ? undefined : 2} style={[styles.detail, { color: whole ? theme.ink : theme.inkSoft }]}>
          {line.detail}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  state: { gap: space.xs },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  label: { flexShrink: 1, fontFamily: font.medium, fontSize: 14, lineHeight: 19 },
  time: { fontFamily: font.regular, fontSize: 14, lineHeight: 19, fontVariant: ["tabular-nums"] },
  detail: { fontFamily: font.regular, fontSize: 15, lineHeight: 21 },
});
