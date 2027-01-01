import { useState } from "react";
import { ActionSheetIOS, ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { ChartBarIcon } from "phosphor-react-native/src/icons/ChartBar";
import { CubeIcon } from "phosphor-react-native/src/icons/Cube";
import { UserIcon } from "phosphor-react-native/src/icons/User";
import { Avatar } from "@/components/avatar";
import { usePerson } from "@/lib/auth";
import { disconnect, placeName, useConnection } from "@/lib/connection";
import { PRIVACY_URL, TERMS_URL, emailSupport, openPage } from "@/lib/links";
import { hostOf } from "@/lib/servers";
import { accountKind, useSession } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";

// Who is signed in and where: the person, with deleting the account behind
// a tap (./profile.tsx), and the organisation the app is in, with the way to
// another behind its own. Then where the phone is connected, with the way to
// another place. At the foot, signing out, which is the same thing: the
// phone is at one place at a time. A server of somebody's own has one
// organisation, which is the server.

export default function Account() {
  const theme = useTheme();
  const router = useRouter();
  const session = useSession();
  const user = usePerson();
  const { connection } = useConnection();
  const [leaving, setLeaving] = useState(false);
  if (session.status !== "ready" || !connection) return null;
  const { account, accounts } = session;

  const name = user?.fullName || user?.firstName || "You";
  const email = user?.email ?? "";
  const own = connection.kind === "server" ? connection : null;
  const others = accounts.length > 1 && !own;
  const where = own ? account.name : placeName(connection);

  const leave = (option: string, message?: string) => {
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: email || name,
        message,
        options: [option, "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
      },
      (index) => {
        if (index !== 0) return;
        // It takes this phone off the person's notifications first (lib/leaving.ts).
        setLeaving(true);
        void disconnect();
      },
    );
  };

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.page}>
      <Text style={[styles.heading, { color: theme.inkFaint }]}>Account</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${email}`}
        onPress={() => router.push("/profile")}
        style={({ pressed }) => [styles.card, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
        <Avatar uri={user?.imageUrl} name={name} size={52} fallback={<UserIcon size={24} color={theme.inkSoft} />} />
        <View style={styles.text}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
            {name}
          </Text>
          {email ? (
            <Text numberOfLines={1} style={[styles.detail, { color: theme.inkSoft }]}>
              {email}
            </Text>
          ) : null}
        </View>
        <CaretRightIcon size={14} color={theme.inkFaint} weight="bold" />
      </Pressable>

      {own ? null : (
        <>
          <Text style={[styles.heading, styles.section, { color: theme.inkFaint }]}>Organization</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${account.name}, ${accountKind()}`}
            accessibilityHint={others ? "Switch organization" : undefined}
            disabled={!others}
            onPress={() => router.push("/organizations")}
            style={({ pressed }) => [styles.card, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
            <Avatar uri={account.imageUrl} name={account.name} size={52} square />
            <View style={styles.text}>
              <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
                {account.name}
              </Text>
              <Text numberOfLines={1} style={[styles.detail, { color: theme.inkSoft }]}>
                {accountKind()}
              </Text>
            </View>
            {others ? <CaretRightIcon size={14} color={theme.inkFaint} weight="bold" /> : null}
          </Pressable>
        </>
      )}

      <Text style={[styles.heading, styles.section, { color: theme.inkFaint }]}>{own ? "Server" : "Connected to"}</Text>
      <View style={[styles.card, { backgroundColor: theme.muted }]}>
        {own ? <Avatar uri={account.imageUrl} name={account.name} size={52} square /> : null}
        <View style={styles.text}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
            {where}
          </Text>
          {own ? (
            <Text numberOfLines={1} style={[styles.detail, { color: theme.inkSoft }]}>
              {hostOf(own.appUrl)}
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Switch to another place"
          disabled={leaving}
          hitSlop={12}
          onPress={() => leave("Sign out and switch", `You are signed out of ${where} on this phone. Then you pick where to connect.`)}
          style={({ pressed }) => [styles.switch, pressed && { opacity: 0.6 }]}>
          <Text style={[styles.switchLabel, { color: theme.ink }]}>Switch</Text>
        </Pressable>
      </View>
      {own ? (
        <Text style={[styles.note, { color: theme.inkFaint }]}>
          Your mates and chats are kept there. Notifications pass through Expo and Apple on their way to this phone.
        </Text>
      ) : null}

      {/* The web's Settings, the pages of it anyone has. */}
      <Text style={[styles.heading, styles.section, { color: theme.inkFaint }]}>Settings</Text>
      <View style={[styles.links, { backgroundColor: theme.muted }]}>
        {(
          [
            ["Usage", "/usage", ChartBarIcon],
            ["Models", "/models", CubeIcon],
          ] as const
        ).map(([label, href, Icon], i) => (
          <Pressable
            key={label}
            accessibilityRole="button"
            onPress={() => router.push(href)}
            style={({ pressed }) => [
              styles.link,
              i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
              pressed && { backgroundColor: theme.mutedPressed },
            ]}>
            <Icon size={20} color={theme.ink} />
            <Text style={[styles.linkLabel, { color: theme.ink }]}>{label}</Text>
            <CaretRightIcon size={14} color={theme.inkFaint} weight="bold" />
          </Pressable>
        ))}
      </View>

      <Text style={[styles.heading, styles.section, { color: theme.inkFaint }]}>About</Text>
      <View style={[styles.links, { backgroundColor: theme.muted }]}>
        {(
          [
            ...(PRIVACY_URL ? [["Privacy policy", () => openPage(PRIVACY_URL)] as const] : []),
            // They are Mates Cloud's.
            ...(TERMS_URL && !own ? [["Terms of service", () => openPage(TERMS_URL)] as const] : []),
            ["Contact support", emailSupport] as const,
          ]
        ).map(([label, open], i) => (
          <Pressable
            key={label}
            accessibilityRole="link"
            onPress={open}
            style={({ pressed }) => [
              styles.link,
              i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
              pressed && { backgroundColor: theme.mutedPressed },
            ]}>
            <Text style={[styles.linkLabel, { color: theme.ink }]}>{label}</Text>
            <CaretRightIcon size={14} color={theme.inkFaint} weight="bold" />
          </Pressable>
        ))}
      </View>

      <Pressable
        accessibilityRole="button"
        disabled={leaving}
        onPress={() => leave("Sign out")}
        style={({ pressed }) => [styles.card, styles.signOut, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
        {leaving ? <ActivityIndicator color={theme.inkFaint} /> : <Text style={[styles.name, { color: theme.ink }]}>Sign out</Text>}
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.page, paddingBottom: space.xxl },
  heading: { fontFamily: font.regular, fontSize: 13, marginBottom: space.sm, paddingHorizontal: space.xs },
  section: { marginTop: 28 },
  links: { borderRadius: radius.card - 4, overflow: "hidden" },
  link: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 52, paddingHorizontal: space.lg },
  linkLabel: { flex: 1, fontFamily: font.regular, fontSize: 16 },
  signOut: { marginTop: 40, minHeight: 52, justifyContent: "center" },
  card: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 76, padding: space.md, borderRadius: radius.card - 4 },
  switch: { paddingHorizontal: space.sm },
  switchLabel: { fontFamily: font.medium, fontSize: 15 },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, marginTop: space.sm, paddingHorizontal: space.xs },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: font.medium, fontSize: 17, lineHeight: 22 },
  detail: { fontFamily: font.regular, fontSize: 14, lineHeight: 19 },
});
