import { Alert, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { disconnect, useConnection } from "@/lib/connection";
import { PRIVACY_URL, openPage } from "@/lib/links";
import { font, radius, space, useTheme } from "@/lib/theme";
import { useNotifyProblem } from "@/mac/notifications";
import { setNotifyWish, useNotifyWish } from "@/mac/notify-wish";
import { useMacPart } from "@/mac/provider";
import { linkWord, OFFLINE_HINT } from "@/mac/status";

// Which Mac this is, what it may send here, and the way to leave it.
// Everything else about the mates is set on the Mac.

function Toggle({ label, value, disabled, onChange }: { label: string; value: boolean; disabled?: boolean; onChange(on: boolean): void }) {
  const theme = useTheme();
  return (
    <View style={styles.toggle}>
      <Text style={[styles.label, { color: disabled ? theme.inkFaint : theme.ink }]}>{label}</Text>
      <Switch accessibilityLabel={label} value={value} disabled={disabled} onValueChange={onChange} style={styles.switch} />
    </View>
  );
}

export default function MacSettings() {
  const theme = useTheme();
  const { connection } = useConnection();
  const link = useMacPart((now) => now.link);
  const state = useMacPart((now) => now.state);
  const wish = useNotifyWish();
  const problem = useNotifyProblem();
  const name = state?.mac || (connection?.kind === "mac" ? connection.name : "Your Mac");

  const leave = () =>
    Alert.alert(`Disconnect from ${name}?`, "Your mates stay on your Mac. This iPhone forgets their chats, and needs a new code to connect again.", [
      { text: "Cancel", style: "cancel" },
      { text: "Disconnect", style: "destructive", onPress: () => void disconnect() },
    ]);

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: theme.background }} contentContainerStyle={styles.page}>
      <Text style={[styles.heading, { color: theme.inkFaint }]}>Your Mac</Text>
      <View style={[styles.card, styles.mac, { backgroundColor: theme.muted }]}>
        <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
          {name}
        </Text>
        <Text style={[styles.detail, { color: theme.inkSoft }]}>{linkWord(link)}</Text>
      </View>
      {link.at === "offline" ? <Text style={[styles.note, { color: theme.inkSoft }]}>{OFFLINE_HINT}</Text> : null}

      <Text style={[styles.heading, styles.section, { color: theme.inkFaint }]}>Notifications</Text>
      <View style={[styles.card, { backgroundColor: theme.muted }]}>
        <Toggle label="Notifications" value={wish.on} onChange={(on) => setNotifyWish({ ...wish, on })} />
        <Toggle label="Show what the mate says" value={wish.on && wish.words} disabled={!wish.on} onChange={(words) => setNotifyWish({ ...wish, words })} />
      </View>
      <Text style={[styles.note, { color: theme.inkSoft }]}>
        Notifications pass through the servers of Apple and Expo. They carry your mate&apos;s name, and what it says only if you turn that on.
      </Text>
      {problem === "denied" ? (
        <Text accessibilityRole="link" onPress={() => void Linking.openSettings()} style={[styles.note, { color: theme.danger }]}>
          Notifications are off for Mates in the iPhone&apos;s Settings. <Text style={styles.link}>Open Settings</Text>
        </Text>
      ) : problem === "failed" ? (
        <Text style={[styles.note, { color: theme.danger }]}>Notifications could not be set up on this iPhone. It is tried again the next time your Mac is found.</Text>
      ) : null}

      <Pressable
        accessibilityRole="button"
        onPress={leave}
        style={({ pressed }) => [styles.card, styles.leave, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
        <Text style={[styles.name, { color: theme.ink }]}>Disconnect</Text>
      </Pressable>
      <Text accessibilityRole="link" onPress={() => openPage(PRIVACY_URL)} style={[styles.note, styles.link, styles.privacy, { color: theme.inkFaint }]}>
        Privacy Policy
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.page, paddingBottom: space.xxl },
  heading: { fontFamily: font.regular, fontSize: 13, marginBottom: space.sm, paddingHorizontal: space.xs },
  section: { marginTop: 28 },
  card: { borderRadius: radius.card - 4, paddingHorizontal: space.lg },
  mac: { minHeight: 76, justifyContent: "center", gap: 2 },
  name: { fontFamily: font.medium, fontSize: 17, lineHeight: 22 },
  detail: { fontFamily: font.regular, fontSize: 14, lineHeight: 19 },
  toggle: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 52 },
  switch: { alignSelf: "center" },
  label: { flex: 1, fontFamily: font.regular, fontSize: 16 },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, marginTop: space.sm, paddingHorizontal: space.xs },
  link: { textDecorationLine: "underline" },
  leave: { marginTop: 40, minHeight: 52, justifyContent: "center" },
  privacy: { marginTop: space.lg, textAlign: "center" },
});
