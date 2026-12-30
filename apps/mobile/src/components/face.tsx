import { StyleSheet, Text, View } from "react-native";
import { Avatar } from "@/components/avatar";
import { MateMascot } from "@/components/mate-mascot";
import type { Who } from "@/lib/channels";
import { font, useTheme } from "@/lib/theme";

// How a channel draws its members (apps/web/src/components/mates/
// channel-face.tsx): a mate by its own face, a person by their picture, or
// their initial when they have none.
export function Face({ who, size }: { who: Who; size: number }) {
  if (who.kind === "agent") {
    return <MateMascot id={who.principalId} name={who.name} shape={who.look?.shape} size={size} />;
  }
  return <Avatar uri={who.imageUrl} name={who.name || "?"} size={size} />;
}

/** How many faces a stack shows before the rest become a count. */
const STACK_FACES = 3;

/**
 * A channel's members as overlapping discs, mates and people alike: the
 * first three, and when there are more, how many more as "+2". Every member
 * sits on the same muted disc, so a row of them reads as one: a mate's face
 * a little inside it, a person's picture filling it. Each disc is ringed in
 * the page's colour so it reads as in front of the one before.
 */
export function MemberStack({ members, size }: { members: readonly Who[]; size: number }) {
  const theme = useTheme();
  const shown = members.slice(0, STACK_FACES);
  const more = members.length - shown.length;
  const ring = { borderColor: theme.background, borderRadius: size / 2 + 2 };
  const disc = { width: size, height: size, borderRadius: size / 2, backgroundColor: theme.muted };
  // Each disc covers half of the one before it.
  const overlap = -Math.round(size * 0.5);
  return (
    <View style={styles.stack}>
      {shown.map((member, i) => (
        <View key={member.principalId} style={[styles.ringed, ring, i > 0 && { marginLeft: overlap }]}>
          <View style={[styles.disc, disc]}>
            <Face who={member} size={member.kind === "agent" ? Math.round(size * 0.76) : size} />
          </View>
        </View>
      ))}
      {more > 0 ? (
        <View style={[styles.ringed, ring, { marginLeft: overlap }]}>
          <View style={[styles.disc, disc]}>
            <Text style={[styles.moreCount, { color: theme.inkSoft, fontSize: size * 0.4 }]}>+{more > 99 ? 99 : more}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { flexDirection: "row", alignItems: "center" },
  ringed: { borderWidth: 2 },
  disc: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
  moreCount: { fontFamily: font.medium },
});
