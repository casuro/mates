import { ActionSheetIOS, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useUser } from "@clerk/expo";
import { useRouter } from "expo-router";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { ChartBarIcon } from "phosphor-react-native/src/icons/ChartBar";
import { CubeIcon } from "phosphor-react-native/src/icons/Cube";
import { UserIcon } from "phosphor-react-native/src/icons/User";
import { Avatar } from "@/components/avatar";
import { PRIVACY_URL, TERMS_URL, emailSupport, openPage } from "@/lib/links";
import { useSignOut } from "@/lib/push";
import { accountKind, useSession } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";

// Who is signed in and where: the person, with deleting the account behind
// a tap (./profile.tsx), and the organisation the app is in, with the way to
// another behind its own. At the foot, signing out.

export default function Account() {
  const theme = useTheme();
  const router = useRouter();
  const session = useSession();
  const { user } = useUser();
  // Signing out takes this phone off the person's notifications first.
  const leaveSignedOut = useSignOut();
  if (session.status !== "ready") return null;
  const { account, accounts } = session;

  const name = user?.fullName || user?.firstName || "You";
  const email = user?.primaryEmailAddress?.emailAddress ?? "";
  const others = accounts.length > 1;

  const leave = () => {
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: email || name,
        options: ["Sign out", "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
      },
      (index) => {
        if (index === 0) leaveSignedOut();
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
            ["Privacy policy", () => openPage(PRIVACY_URL)],
            ["Terms of service", () => openPage(TERMS_URL)],
            ["Contact support", emailSupport],
          ] as const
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
        onPress={leave}
        style={({ pressed }) => [styles.card, styles.signOut, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
        <Text style={[styles.name, { color: theme.ink }]}>Sign out</Text>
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
  text: { flex: 1, gap: 2 },
  name: { fontFamily: font.medium, fontSize: 17, lineHeight: 22 },
  detail: { fontFamily: font.regular, fontSize: 14, lineHeight: 19 },
});
