import { Pressable, StyleSheet, Text, View } from "react-native";
import { WifiSlashIcon } from "phosphor-react-native/src/icons/WifiSlash";
import { Button } from "@/components/button";
import { disconnect } from "@/lib/connection";
import { font, radius, space, useTheme } from "@/lib/theme";
import type { LinkState } from "./link";
import { useMac, useMacPart } from "./provider";

// How the connection to the Mac is, where that is something to know: over
// the list and over a chat's message box. Nothing while all is well.

/** In a word, for the settings screen. */
export function linkWord(link: LinkState): string {
  switch (link.at) {
    case "ready":
      return "Connected";
    case "connecting":
      return "Connecting…";
    case "waiting":
      return "Waiting to be allowed";
    case "offline":
      return "Offline";
    case "refused":
      return "Not connected any more";
    case "version":
      return "Needs an update";
  }
}

export const OFFLINE_HINT = "Make sure it is awake, Mates is open on it, and both are on the same Wi-Fi or use Tailscale.";

export function MacStatus() {
  const theme = useTheme();
  const mac = useMac();
  const link = useMacPart((now) => now.link);
  const here = useMacPart((now) => now.here);

  if (link.at === "refused" || link.at === "version") {
    const [title, body] =
      link.at === "refused"
        ? ["This iPhone was removed on your Mac", "To connect it again, scan a new code on your Mac under Settings, iPhone."]
        : link.update === "mac"
          ? ["Update Mates on your Mac", "Your Mac has an older version that this iPhone cannot talk to."]
          : ["Update Mates on this iPhone", "Your Mac has a newer version that this one cannot talk to."];
    return (
      <View accessibilityRole="alert" style={[styles.card, { backgroundColor: theme.muted }]}>
        <Text style={[styles.title, { color: theme.ink }]}>{title}</Text>
        <Text style={[styles.body, { color: theme.inkSoft }]}>{body}</Text>
        <View style={styles.action}>
          {link.at === "refused" ? (
            <Button label="Connect again or elsewhere" onPress={() => void disconnect()} />
          ) : (
            <Button label="Try again" onPress={() => mac.wake()} />
          )}
        </View>
      </View>
    );
  }
  if (here) return null;
  const offline = link.at === "offline";
  return (
    <View accessibilityLiveRegion="polite" style={[styles.line, { backgroundColor: theme.muted }]}>
      <WifiSlashIcon size={18} color={theme.inkSoft} style={styles.icon} />
      <View style={styles.text}>
        <Text style={[styles.lineTitle, { color: theme.ink }]}>
          {offline ? "Your Mac is offline" : link.at === "waiting" ? "Allow this iPhone on your Mac" : "Connecting to your Mac…"}
        </Text>
        {offline ? <Text style={[styles.body, { color: theme.inkSoft }]}>{OFFLINE_HINT}</Text> : null}
      </View>
      {offline ? (
        <Pressable accessibilityRole="button" hitSlop={12} onPress={() => mac.wake()}>
          <Text style={[styles.lineTitle, { color: theme.ink }]}>Try again</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card - 4, padding: space.lg, gap: space.xs },
  title: { fontFamily: font.medium, fontSize: 17, lineHeight: 22 },
  body: { fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  action: { marginTop: space.md },
  line: { flexDirection: "row", alignItems: "flex-start", gap: space.md, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  icon: { marginTop: 1 },
  text: { flex: 1, gap: 2 },
  lineTitle: { fontFamily: font.medium, fontSize: 14, lineHeight: 20 },
});
