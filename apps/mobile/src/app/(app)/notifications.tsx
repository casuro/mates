import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useMutation, useQuery } from "convex/react";
import { useRouter } from "expo-router";
import { ApprovalRow } from "@/components/approvals/approval-row";
import { useApprovals, useNow } from "@/components/approvals/use-approvals";
import { MateMascot } from "@/components/mate-mascot";
import { api } from "@/lib/convex";
import { useAccount } from "@/lib/session";
import { font, space, useTheme } from "@/lib/theme";
import { listWhen } from "@/lib/when";

// What the owner's mates want them for: the notices behind the web's bell
// (mates.channels.notifiesForOwner), newest first. Opening one reads it and
// goes to the channel it came from, as the web's bell does. Above them, what
// their mates may not do before they say so, each the way to its chat.
export default function Notifications() {
  const theme = useTheme();
  const router = useRouter();
  const account = useAccount();
  const notices = useQuery(api.mates.channels.notifiesForOwner, { organizationId: account._id });
  const approvals = useApprovals();
  const mates = useQuery(api.mates.index.list, { organizationId: account._id });
  const now = useNow();
  const markRead = useMutation(api.mates.channels.markNotifyRead);

  return (
    <FlatList
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.list}
      data={notices ?? []}
      ListHeaderComponent={
        <>
          {approvals?.map((request) => (
            <ApprovalRow
              key={request.approvalId}
              request={request}
              shape={mates?.find((mate) => mate._id === request.mateId)?.shape}
              now={now}
            />
          ))}
        </>
      }
      keyExtractor={(notice) => notice.eventId}
      renderItem={({ item }) => {
        const mate = item.mateName || "Your mate";
        const where = item.channelType === "direct" ? `With ${item.channelTitle}` : `In #${item.channelTitle}`;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${mate} needs you. ${where}. ${item.body}`}
            onPress={() => {
              // Reading is a courtesy to the badge; the chat opens either way.
              void markRead({ eventId: item.eventId, mateId: item.mateId }).catch(() => undefined);
              router.push({ pathname: "/channel/[channelId]", params: { channelId: item.channelId } });
            }}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.muted }]}>
            <MateMascot id={item.mateId} name={mate} shape={item.mateShape} size={44} />
            <View style={styles.text}>
              <View style={styles.top}>
                <Text numberOfLines={1} style={[styles.title, { color: theme.ink }]}>
                  <Text style={styles.strong}>{mate}</Text> needs you
                </Text>
                <Text style={[styles.when, { color: theme.inkFaint }]}>{listWhen(item.createdAt)}</Text>
              </View>
              <Text numberOfLines={1} style={[styles.where, { color: theme.inkFaint }]}>
                {where}
              </Text>
              {item.body ? (
                <Text numberOfLines={3} style={[styles.body, { color: theme.inkSoft }]}>
                  {item.body}
                </Text>
              ) : null}
            </View>
          </Pressable>
        );
      }}
      ListEmptyComponent={
        notices === undefined || approvals === undefined || approvals.length ? undefined : (
          <View style={styles.empty}>
            <Text style={[styles.emptyTitle, { color: theme.ink }]}>Nothing needs you</Text>
            <Text style={[styles.emptyBody, { color: theme.inkSoft }]}>
              When one of your mates needs you, it shows up here.
            </Text>
          </View>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.sm, paddingTop: space.sm, paddingBottom: space.xxl },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 14, paddingHorizontal: space.md, paddingVertical: space.md, borderRadius: 18 },
  text: { flex: 1, gap: 2 },
  top: { flexDirection: "row", alignItems: "baseline", gap: space.sm },
  title: { flex: 1, fontFamily: font.regular, fontSize: 16, lineHeight: 21 },
  strong: { fontFamily: font.medium },
  when: { fontFamily: font.regular, fontSize: 13 },
  where: { fontFamily: font.regular, fontSize: 13 },
  body: { fontFamily: font.regular, fontSize: 15, lineHeight: 21, marginTop: 2 },
  empty: { alignItems: "center", paddingTop: 120, paddingHorizontal: space.xxl, gap: space.sm },
  emptyTitle: { fontFamily: font.medium, fontSize: 20 },
  emptyBody: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, textAlign: "center" },
});
