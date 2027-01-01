import { useMemo } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Stack, useRouter } from "expo-router";
import { GearSixIcon } from "phosphor-react-native/src/icons/GearSix";
import type { PhoneMate } from "../../../../web/src/lib/phone-link/protocol";
import { MateMascot } from "@/components/mate-mascot";
import { MatesWordmark } from "@/components/mates-wordmark";
import { font, space, useTheme } from "@/lib/theme";
import { listWhen } from "@/lib/when";
import { inOrder, openNeeds } from "@/mac/chats";
import { faceOf } from "@/mac/face";
import { NeedCard } from "@/mac/need-card";
import { useMacPart } from "@/mac/provider";
import { MacStatus } from "@/mac/status";

// The mates that live on the person's Mac, as the cloud's are listed
// ((app)/index.tsx): what waits for them on top, then each mate with what it
// is at, or what was said last.

function MateRow({ mate, here }: { mate: PhoneMate; /** The Mac is there, so that "working" is true now. */ here: boolean }) {
  const theme = useTheme();
  const router = useRouter();
  const working = here && mate.status === "working";
  const line = working
    ? (mate.doing ?? "Working…")
    : here && mate.status === "waiting"
      ? "Waits for you"
      : (mate.last?.text ?? mate.job).replace(/\s+/g, " ").trim();
  const when = mate.last ? listWhen(mate.last.at) : "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[mate.name, mate.unread && "New", line, when].filter(Boolean).join(". ")}
      onPress={() => router.push({ pathname: "/on-mac/mate/[mateId]", params: { mateId: mate.id } })}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.muted }]}>
      <MateMascot id={mate.id} name={mate.name} shape={faceOf(mate)} size={52} working={working} />
      <View style={styles.text}>
        <View style={styles.top}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
            {mate.name}
          </Text>
          {when ? <Text style={[styles.when, { color: theme.inkFaint }]}>{when}</Text> : null}
        </View>
        <View style={styles.bottom}>
          <Text numberOfLines={1} style={[styles.line, mate.unread && styles.unread, { color: mate.unread ? theme.ink : theme.inkSoft }]}>
            {line}
          </Text>
          {mate.unread ? <View style={[styles.dot, { backgroundColor: theme.positive }]} /> : null}
        </View>
      </View>
    </Pressable>
  );
}

function SettingsButton() {
  const theme = useTheme();
  const router = useRouter();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Settings" hitSlop={8} onPress={() => router.push("/on-mac/settings")} style={styles.headerButton}>
      <GearSixIcon size={20} color={theme.ink} />
    </Pressable>
  );
}

export default function MacMates() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const state = useMacPart((now) => now.state);
  const link = useMacPart((now) => now.link.at);
  const mates = useMemo(() => (state ? inOrder(state.mates) : []), [state]);
  const needs = useMemo(() => (state ? openNeeds(state) : []), [state]);
  const here = useMacPart((now) => now.here);

  return (
    <>
      <Stack.Screen options={{ headerTitle: () => <MatesWordmark height={22} />, headerLeft: () => <SettingsButton /> }} />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={[styles.list, { paddingBottom: space.xxl + insets.bottom }]}
        data={mates}
        keyExtractor={(mate) => mate.id}
        renderItem={({ item }) => <MateRow mate={item} here={here} />}
        ListHeaderComponent={
          <View style={styles.head}>
            <MacStatus />
            {/* Offline nobody could answer them, and they may be answered already. */}
            {here
              ? needs.map(({ need, mate }) => (
                  <NeedCard
                    key={need.id}
                    need={need}
                    mate={mate}
                    onMate={() => router.push({ pathname: "/on-mac/mate/[mateId]", params: { mateId: mate.id } })}
                  />
                ))
              : null}
          </View>
        }
        ListEmptyComponent={
          state ? (
            <View style={styles.empty}>
              <Text style={[styles.emptyTitle, { color: theme.ink }]}>No mates yet</Text>
              <Text style={[styles.emptyBody, { color: theme.inkSoft }]}>Mates you make on your Mac show up here.</Text>
            </View>
          ) : here || link === "connecting" ? (
            <View style={styles.empty}>
              <ActivityIndicator color={theme.inkFaint} />
            </View>
          ) : undefined
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.sm, paddingTop: space.md },
  head: { gap: space.sm, paddingHorizontal: space.sm, paddingBottom: space.sm },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 76, paddingHorizontal: space.md, paddingVertical: space.md, borderRadius: 20 },
  text: { flex: 1, gap: 3 },
  top: { flexDirection: "row", alignItems: "baseline", gap: space.sm },
  bottom: { flexDirection: "row", alignItems: "center", gap: space.sm },
  name: { flex: 1, fontFamily: font.medium, fontSize: 17, lineHeight: 22 },
  when: { fontFamily: font.regular, fontSize: 13 },
  line: { flex: 1, fontFamily: font.regular, fontSize: 15, lineHeight: 20 },
  unread: { fontFamily: font.medium },
  dot: { width: 10, height: 10, borderRadius: 5 },
  headerButton: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  empty: { alignItems: "center", paddingTop: 96, paddingHorizontal: space.xxl, gap: space.sm },
  emptyTitle: { fontFamily: font.medium, fontSize: 20 },
  emptyBody: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, textAlign: "center" },
});
