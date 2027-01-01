import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useQuery } from "convex/react";
import { useRouter, type Href } from "expo-router";
import type { Icon } from "phosphor-react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { KanbanIcon } from "phosphor-react-native/src/icons/Kanban";
import { PuzzlePieceIcon } from "phosphor-react-native/src/icons/PuzzlePiece";
import { SquaresFourIcon } from "phosphor-react-native/src/icons/SquaresFour";
import { useOwnServer } from "@/lib/connection";
import { api } from "@/lib/convex";
import { waitingCount } from "@/lib/projects";
import { useAccount } from "@/lib/session";
import { font, space, useTheme } from "@/lib/theme";
import { useProjects } from "@/lib/use-projects";

// The row of cards at the head of the home screen: what the person has
// besides their mates, each an icon over its name. The cards share the
// width evenly; once there are more than fit, the row scrolls sideways.

interface HomeCard {
  label: string;
  href: Href;
  icon: Icon;
  /** There, and not to be opened. */
  off?: boolean;
  /** How many things in it wait for the person. */
  waiting?: string;
}

const PROJECTS: HomeCard = { label: "Projects", href: "/projects", icon: KanbanIcon };
const APPS: HomeCard = { label: "Apps", href: "/apps", icon: SquaresFourIcon };
const PLUGINS: HomeCard = { label: "Plugins", href: "/plugins", icon: PuzzlePieceIcon };

/** The least a card is wide: three fit the narrowest iPhone, "Not available" on one of them included. */
const CARD_WIDTH = 96;

function Card({ card }: { card: HomeCard }) {
  const theme = useTheme();
  const router = useRouter();
  const { icon: CardIcon, label, off, waiting } = card;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={off ? `${label}, not available` : waiting ? `${label}, ${waiting} waiting for you` : label}
      disabled={off}
      onPress={() => router.push(card.href)}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: pressed ? theme.mutedPressed : theme.muted },
      ]}>
      <View style={styles.top}>
        <CardIcon size={24} color={off ? theme.inkFaint : theme.ink} />
        {off ? (
          <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.off, { color: theme.inkSoft }]}>
            Not available
          </Text>
        ) : null}
        {waiting ? (
          <View style={[styles.waiting, { backgroundColor: theme.warning }]}>
            <Text maxFontSizeMultiplier={1.4} style={styles.count}>
              {waiting}
            </Text>
          </View>
        ) : null}
      </View>
      <Text numberOfLines={1} maxFontSizeMultiplier={2} style={[styles.label, { color: off ? theme.inkFaint : theme.ink }]}>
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
  const projects = useProjects(account._id);
  const waiting = projects && !(projects instanceof Error) ? waitingCount(projects) : "";
  const cards = [{ ...PROJECTS, waiting }, ...(hasApps ? [APPS] : own ? [{ ...APPS, off: true }] : []), PLUGINS];
  return (
    <ScrollView
      horizontal
      alwaysBounceHorizontal={false}
      showsHorizontalScrollIndicator={false}
      style={styles.scroll}
      contentContainerStyle={styles.row}>
      {hasApps === undefined
        ? [0, 1, 2].map((i) => <View key={i} style={[styles.card, { backgroundColor: theme.muted }]} />)
        : cards.map((card) => <Card key={card.label} card={card} />)}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // Out to the screen's edges, past the list's own padding, so cards that
  // scroll leave at the edge; the row starts where the phone row above does.
  scroll: { flexGrow: 0, marginHorizontal: -space.sm, marginBottom: space.sm },
  row: { flexGrow: 1, gap: space.sm, paddingHorizontal: space.sm + space.xs },
  card: {
    minWidth: CARD_WIDTH,
    minHeight: 84,
    flexGrow: 1,
    justifyContent: "center",
    gap: space.sm,
    borderRadius: 12,
    paddingHorizontal: space.lg,
    paddingVertical: 14,
  },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  off: { flexShrink: 1, fontFamily: font.regular, fontSize: 12, lineHeight: 16 },
  waiting: { minWidth: 20, minHeight: 20, borderRadius: 10, paddingHorizontal: 5, alignItems: "center", justifyContent: "center" },
  // Dark on the yellow in both themes.
  count: { fontFamily: font.semibold, fontSize: 11, lineHeight: 14, color: "#10121a" },
  label: { fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
});
