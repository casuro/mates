import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useQuery } from "convex/react";
import { useRouter, type Href } from "expo-router";
import type { Icon } from "phosphor-react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { PuzzlePieceIcon } from "phosphor-react-native/src/icons/PuzzlePiece";
import { SquaresFourIcon } from "phosphor-react-native/src/icons/SquaresFour";
import { useOwnServer } from "@/lib/connection";
import { api } from "@/lib/convex";
import { useAccount } from "@/lib/session";
import { font, space, useTheme } from "@/lib/theme";

// The row of cards at the head of the home screen: what the person has
// besides their mates, each an icon over its name. The cards share the
// width evenly; once there are more than fit, the row scrolls sideways.

interface HomeCard {
  label: string;
  href: Href;
  icon: Icon;
  /** There, and not to be opened. */
  off?: boolean;
}

const APPS: HomeCard = { label: "Apps", href: "/apps", icon: SquaresFourIcon };
const PLUGINS: HomeCard = { label: "Plugins", href: "/plugins", icon: PuzzlePieceIcon };

/** The least a card is wide. */
const CARD_WIDTH = 128;

function Card({ card, alone }: { card: HomeCard; alone: boolean }) {
  const theme = useTheme();
  const router = useRouter();
  const { icon: CardIcon, label, off } = card;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={off ? `${label}, not available` : label}
      disabled={off}
      onPress={() => router.push(card.href)}
      style={({ pressed }) => [
        styles.card,
        alone ? styles.alone : styles.stacked,
        { backgroundColor: pressed ? theme.mutedPressed : theme.muted },
      ]}>
      <View style={styles.top}>
        <CardIcon size={alone ? 20 : 24} color={off ? theme.inkFaint : theme.ink} />
        {off ? (
          <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.off, { color: theme.inkSoft }]}>
            Not available
          </Text>
        ) : null}
      </View>
      <Text numberOfLines={1} maxFontSizeMultiplier={2} style={[styles.label, alone && styles.aloneLabel, { color: off ? theme.inkFaint : theme.ink }]}>
        {label}
      </Text>
    </Pressable>
  );
}

export function HomeCards() {
  const theme = useTheme();
  const account = useAccount();
  // Not every account has Apps; undefined while that is being asked.
  const hasApps = useQuery(api.microApps.flag.enabled, { organizationId: account._id });
  // A server of somebody's own cannot build them yet (SELF_HOSTING.md): there the card says so.
  const own = useOwnServer();
  const cards = hasApps ? [APPS, PLUGINS] : own ? [{ ...APPS, off: true }, PLUGINS] : [PLUGINS];
  return (
    <ScrollView
      horizontal
      alwaysBounceHorizontal={false}
      showsHorizontalScrollIndicator={false}
      style={styles.scroll}
      contentContainerStyle={styles.row}>
      {hasApps === undefined
        ? [0, 1].map((i) => <View key={i} style={[styles.card, styles.stacked, { backgroundColor: theme.muted }]} />)
        : cards.map((card) => <Card key={card.label} card={card} alone={cards.length === 1} />)}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // Out to the screen's edges, past the list's own padding, so cards that
  // scroll leave at the edge; the row starts where the phone row above does.
  scroll: { flexGrow: 0, marginHorizontal: -space.sm, marginBottom: space.sm },
  row: { flexGrow: 1, gap: space.sm, paddingHorizontal: space.sm + space.xs },
  card: { width: CARD_WIDTH, flexGrow: 1, borderRadius: 12, paddingHorizontal: space.lg },
  stacked: { minHeight: 84, justifyContent: "center", gap: space.sm, paddingVertical: 14 },
  // One card has the width to itself: a single line, as the phone row is.
  alone: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: space.md },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  off: { flexShrink: 1, fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  label: { fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
  aloneLabel: { flex: 1 },
});
