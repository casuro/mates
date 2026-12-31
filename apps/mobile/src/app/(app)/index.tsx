import type { ReactNode } from "react";
import { ActionSheetIOS, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "convex/react";
import { Stack, useRouter } from "expo-router";
// One icon at a time; the types for these paths come from tsconfig.json.
import { BellIcon } from "phosphor-react-native/src/icons/Bell";
import { PlusIcon } from "phosphor-react-native/src/icons/Plus";
import { UserIcon } from "phosphor-react-native/src/icons/User";
import { WaitingOnYou } from "@/components/approvals/approval-row";
import { useApprovals, useWaiting } from "@/components/approvals/use-approvals";
import { MatesWordmark } from "@/components/mates-wordmark";
import { MemberStack } from "@/components/face";
import { Glass } from "@/components/glass";
import { HomeCards } from "@/components/home/home-cards";
import { MateMascot } from "@/components/mate-mascot";
import { VerifyPhoneEntry } from "@/components/verify-phone";
import { toJoin } from "@/lib/channel-rules";
import type { Channel } from "@/lib/channels";
import { api, type Doc } from "@/lib/convex";
import { channelName } from "@/lib/mate-chat";
import { useAccount } from "@/lib/session";
import { font, space, useTheme } from "@/lib/theme";
import { listWhen } from "@/lib/when";

// Your mates, as a messaging app lists its conversations: each one's face,
// its name, what it is for, and when you last talked. Most recently talked
// to first (mates.index.list orders them).

/** The size of a face in a channel's row. */
const CHANNEL_FACE = 28;

/** The size of a floating button. */
const FLOATING = 56;

/** What a mate is for, on one line. */
function purposeOf(instructions: string): string {
  return instructions.replace(/\s+/g, " ").trim();
}

function MateRow({ mate }: { mate: Doc<"mates"> }) {
  const theme = useTheme();
  const router = useRouter();
  const purpose = purposeOf(mate.instructions);
  const waiting = useWaiting(mate._id);
  const when = mate.lastMessageAt ? listWhen(mate.lastMessageAt) : "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[mate.name, waiting ? "Waiting on you" : "", purpose, when].filter(Boolean).join(". ")}
      onPress={() => router.push({ pathname: "/mate/[mateId]", params: { mateId: mate._id } })}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.muted }]}>
      <MateMascot id={mate._id} name={mate.name} shape={mate.shape} size={52} />
      <View style={styles.text}>
        <View style={styles.top}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
            {mate.name}
          </Text>
          {when ? <Text style={[styles.when, { color: theme.inkFaint }]}>{when}</Text> : null}
        </View>
        {waiting ? (
          <WaitingOnYou />
        ) : purpose ? (
          <Text numberOfLines={1} style={[styles.purpose, { color: theme.inkSoft }]}>
            {purpose}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const CHANNEL_KIND: Record<string, string> = {
  public: "Public channel",
  private: "Private channel",
  direct: "Direct channel",
};

// A channel the person is in, on one compact line: the faces of who is in
// it, then its name. Everyone in it is shown, people and mates alike, the
// first three as faces and the rest as a count.
function ChannelRow({ channel }: { channel: Channel }) {
  const theme = useTheme();
  const router = useRouter();
  const title = channelName(channel);
  const members = useQuery(api.mates.channels.members, { channelId: channel._id });
  const faces = (members ?? []).map((member) => ({
    principalId: member.principalId,
    name: member.name || (member.kind === "agent" ? "A mate" : "Someone"),
    kind: member.kind,
    you: member.you,
    ...(member.look ? { look: member.look } : {}),
    ...(member.imageUrl ? { imageUrl: member.imageUrl } : {}),
  }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${CHANNEL_KIND[channel.type] ?? "Channel"}, ${faces.length} ${faces.length === 1 ? "member" : "members"}`}
      onPress={() => router.push({ pathname: "/channel/[channelId]", params: { channelId: channel._id } })}
      style={({ pressed }) => [styles.channelRow, pressed && { backgroundColor: theme.muted }]}>
      <View style={styles.channelFaces}>
        <MemberStack members={faces} size={CHANNEL_FACE} />
      </View>
      <Text numberOfLines={1} style={[styles.channelName, { color: theme.ink }]}>
        {title}
      </Text>
    </Pressable>
  );
}

// The header's two buttons, each an icon on the glass circle the system
// gives a header item: the profile icon, which opens the owner's account,
// and the bell, with how many of their mates' notices are unread and requests wait.
function AccountButton() {
  const theme = useTheme();
  const router = useRouter();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Account"
      hitSlop={8}
      onPress={() => router.push("/account")}
      style={styles.headerButton}>
      <UserIcon size={20} color={theme.ink} />
    </Pressable>
  );
}

function NotificationsButton({ unread }: { unread: number }) {
  const theme = useTheme();
  const router = useRouter();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={unread ? `Notifications, ${unread} unread` : "Notifications"}
      hitSlop={8}
      onPress={() => router.push("/notifications")}
      style={styles.headerButton}>
      <BellIcon size={20} color={theme.ink} />
      {unread > 0 ? (
        <View style={[styles.badge, { backgroundColor: theme.positive, borderColor: theme.background }]}>
          <Text style={[styles.badgeCount, { color: theme.onPositive }]}>{unread > 9 ? "9+" : unread}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

// The home screen's one button, for a new mate or channel, floating over the list on glass
// as the header's buttons do.
function FloatingButton({ label, onPress, children }: { label: string; onPress(): void; children: ReactNode }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={6} onPress={onPress}>
      <Glass interactive style={styles.floating}>
        {children}
      </Glass>
    </Pressable>
  );
}

export default function Mates() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const account = useAccount();
  const mates = useQuery(api.mates.index.list, { organizationId: account._id });
  const notices = useQuery(api.mates.channels.notifiesForOwner, { organizationId: account._id });
  const approvals = useApprovals();
  const unread = (notices?.length ?? 0) + (approvals?.length ?? 0);
  // The channels the person is in or watches; a public one they have not
  // joined is not listed, as on the web's sidebar.
  const channels = useQuery(api.mates.channels.list, { organizationId: account._id });
  const mine = (channels ?? []).filter((channel) => channel.member);
  const joinable = toJoin(channels ?? []).length > 0;

  const add = () => {
    const ways = [
      { label: "New mate", go: () => router.push("/new-mate") },
      { label: "New channel", go: () => router.push("/new-channel") },
      ...(joinable ? [{ label: "Join a channel", go: () => router.push("/join-channel") }] : []),
    ];
    ActionSheetIOS.showActionSheetWithOptions(
      { options: [...ways.map((way) => way.label), "Cancel"], cancelButtonIndex: ways.length },
      (index) => ways[index]?.go(),
    );
  };

  return (
    <>
      <Stack.Screen
        options={{
          headerTitle: () => <MatesWordmark height={22} />,
          headerLeft: () => <AccountButton />,
          headerRight: () => <NotificationsButton unread={unread} />,
        }}
      />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ backgroundColor: theme.background }}
        // Room below the last row for the button that floats over the list.
        contentContainerStyle={[styles.list, { paddingBottom: FLOATING + space.xxl + insets.bottom }]}
        data={mates ?? []}
        keyExtractor={(mate) => mate._id}
        renderItem={({ item }) => <MateRow mate={item} />}
        // What an edition asks of a new person heads the list
        // (components/verify-phone.tsx). Under it, the ways to the person's apps and plugins.
        ListHeaderComponent={
          <>
            <VerifyPhoneEntry variant="row" />
            <HomeCards />
          </>
        }
        ListFooterComponent={
          mine.length ? (
            <View>
              <Text style={[styles.heading, { color: theme.inkFaint }]}>Channels</Text>
              {mine.map((channel) => (
                <ChannelRow key={channel._id} channel={channel} />
              ))}
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          mates === undefined ? (
            <View>
              {[0, 1, 2, 3].map((i) => (
                <View key={i} style={styles.row}>
                  <View style={[styles.ghostFace, { backgroundColor: theme.muted }]} />
                  <View style={styles.text}>
                    <View style={[styles.ghostLine, styles.ghostName, { backgroundColor: theme.muted }]} />
                    <View style={[styles.ghostLine, { backgroundColor: theme.muted }]} />
                  </View>
                </View>
              ))}
            </View>
          ) : (
            <View style={styles.empty}>
              <Text style={[styles.emptyTitle, { color: theme.ink }]}>No mates yet</Text>
              <Text style={[styles.emptyBody, { color: theme.inkSoft }]}>Mates you make on the web show up here.</Text>
            </View>
          )
        }
      />
      <View pointerEvents="box-none" style={[styles.actions, { bottom: Math.max(insets.bottom, space.lg) }]}>
        <FloatingButton label="New mate or channel" onPress={add}>
          <PlusIcon size={24} color={theme.ink} weight="bold" />
        </FloatingButton>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.sm, paddingTop: space.md },
  actions: { position: "absolute", right: space.xl },
  floating: { width: FLOATING, height: FLOATING, borderRadius: FLOATING / 2, alignItems: "center", justifyContent: "center" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 76,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    borderRadius: 20,
  },
  heading: { fontFamily: font.regular, fontSize: 13, paddingHorizontal: space.md, paddingTop: space.xl, paddingBottom: space.xs },
  channelRow: { flexDirection: "row", alignItems: "center", gap: space.md, height: 44, paddingHorizontal: space.md, borderRadius: 14 },
  // Wide enough for three faces and a count, so every name starts at the same place.
  channelFaces: { width: CHANNEL_FACE * 2.5 + 12, justifyContent: "center" },
  channelName: { flex: 1, fontFamily: font.regular, fontSize: 16, lineHeight: 21 },
  text: { flex: 1, gap: 3 },
  top: { flexDirection: "row", alignItems: "baseline", gap: space.sm },
  name: { flex: 1, fontFamily: font.medium, fontSize: 17, lineHeight: 22 },
  when: { fontFamily: font.regular, fontSize: 13 },
  purpose: { fontFamily: font.regular, fontSize: 15, lineHeight: 20 },
  headerButton: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  badge: {
    position: "absolute",
    top: -2,
    right: -4,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeCount: { fontFamily: font.semibold, fontSize: 10, lineHeight: 12 },
  ghostFace: { width: 52, height: 52, borderRadius: 26 },
  ghostLine: { height: 12, borderRadius: 6, width: "80%" },
  ghostName: { width: "45%", height: 14, marginBottom: 6 },
  empty: { alignItems: "center", paddingTop: 96, paddingHorizontal: space.xxl, gap: space.sm },
  emptyTitle: { fontFamily: font.medium, fontSize: 20 },
  emptyBody: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, textAlign: "center" },
});
