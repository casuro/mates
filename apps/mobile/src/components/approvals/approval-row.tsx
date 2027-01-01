import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { MateMascot } from "@/components/mate-mascot";
import { scopeName } from "@/lib/channels";
import { font, space, useTheme } from "@/lib/theme";
import { rowOf, timeLeft } from "./request";
import type { Request } from "./use-approvals";

/** A request in Notifications: the way to the chat it is answered in. */
export function ApprovalRow({ request, shape, now }: { request: Request; shape?: string | null; now: number }) {
  const theme = useTheme();
  const router = useRouter();
  const { title, what } = rowOf(request, scopeName(request.scope));
  const left = timeLeft(request.expiresAt, now);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Waiting on you. ${title}. ${what}. ${left}`}
      onPress={() => router.push({ pathname: "/mate/[mateId]", params: { mateId: request.mateId } })}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.muted }]}>
      <MateMascot id={request.mateId} name={request.mateName} shape={shape} size={44} />
      <View style={styles.text}>
        <Text style={[styles.title, { color: theme.ink }]}>{title}</Text>
        <Text style={[styles.what, { color: theme.inkSoft }]}>{what}</Text>
        <Text style={[styles.left, { color: theme.inkFaint }]}>{left}</Text>
      </View>
    </Pressable>
  );
}

/** On a mate's row at home, in place of what it is for. */
export function WaitingOnYou() {
  const theme = useTheme();
  return (
    <View style={styles.waiting}>
      <View style={[styles.dot, { backgroundColor: theme.positive }]} />
      <Text numberOfLines={1} style={[styles.waitingText, { color: theme.ink }]}>
        Waiting on you
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 14, padding: space.md, borderRadius: 18 },
  text: { flex: 1, gap: 2 },
  title: { fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
  what: { fontFamily: font.regular, fontSize: 15, lineHeight: 21 },
  left: { fontFamily: font.regular, fontSize: 13 },
  waiting: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  waitingText: { flexShrink: 1, fontFamily: font.medium, fontSize: 15, lineHeight: 20 },
});
