import { useState } from "react";
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useMutation, useQuery } from "convex/react";
import { useRouter } from "expo-router";
import { MemberStack } from "@/components/face";
import { toJoin } from "@/lib/channel-rules";
import type { Channel } from "@/lib/channels";
import { api } from "@/lib/convex";
import { channelName } from "@/lib/mate-chat";
import { refusalOf } from "@/lib/refusal";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";

// The organization's public channels the person is not in, to join one
// (the web's new-channel-dialog.tsx PublicChannels).

export default function JoinChannel() {
  const theme = useTheme();
  const router = useRouter();
  const account = useAccount();
  const channels = useQuery(api.mates.channels.list, { organizationId: account._id });
  const join = useMutation(api.mates.channels.join);
  const [joining, setJoining] = useState<string | null>(null);

  const enter = (channel: Channel) => {
    setJoining(channel._id);
    join({ channelId: channel._id }).then(
      () => router.replace({ pathname: "/channel/[channelId]", params: { channelId: channel._id } }),
      (error: unknown) => {
        setJoining(null);
        Alert.alert("Not joined", refusalOf(error, "Check your connection and try again."));
      },
    );
  };
  // The one being joined stays until its own screen takes over.
  const open = (channels ?? []).filter((channel) => channel._id === joining || toJoin([channel]).length > 0);

  return (
    <FlatList
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.list}
      data={open}
      keyExtractor={(channel) => channel._id}
      renderItem={({ item }) => (
        <View style={styles.row}>
          <View style={styles.faces}>
            <MemberStack members={item.faces.map((face) => ({ ...face, name: face.name || "Someone", you: false }))} size={28} />
          </View>
          <View style={styles.text}>
            <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
              {channelName(item)}
            </Text>
            {item.purpose ? (
              <Text numberOfLines={1} style={[styles.purpose, { color: theme.inkSoft }]}>
                {item.purpose}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Join ${channelName(item)}`}
            accessibilityState={{ disabled: joining !== null, busy: joining === item._id }}
            disabled={joining !== null}
            hitSlop={4}
            onPress={() => enter(item)}
            style={({ pressed }) => [styles.join, { backgroundColor: theme.ink }, pressed && { opacity: 0.9 }]}>
            {joining === item._id ? <ActivityIndicator color={theme.onInk} /> : <Text style={[styles.joinLabel, { color: theme.onInk }]}>Join</Text>}
          </Pressable>
        </View>
      )}
      ListEmptyComponent={
        channels === undefined ? (
          <ActivityIndicator color={theme.inkFaint} style={styles.empty} />
        ) : (
          <Text style={[styles.none, styles.empty, { color: theme.inkSoft }]}>No channels to join.</Text>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.page, paddingVertical: space.md },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 64, paddingVertical: space.sm },
  faces: { width: 68 },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: font.medium, fontSize: 16 },
  purpose: { fontFamily: font.regular, fontSize: 14 },
  join: { minWidth: 68, minHeight: 36, paddingHorizontal: space.lg, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
  joinLabel: { fontFamily: font.medium, fontSize: 15 },
  empty: { marginTop: 96 },
  none: { fontFamily: font.regular, fontSize: 15, textAlign: "center" },
});
