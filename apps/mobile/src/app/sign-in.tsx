import { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Button } from "@/components/button";
import { MatesWordmark } from "@/components/mates-wordmark";
import { signInToCloud } from "@/lib/auth";
import { connect, useConnection } from "@/lib/connection";
import { CLOUD } from "@/lib/env-cloud";
import { PRIVACY_URL, TERMS_URL, openPage } from "@/lib/links";
import { CHARACTER_PORTRAITS } from "@/lib/mascot-characters";
import { font, space, useTheme } from "@/lib/theme";

// Where are your mates? Most people press Sign in, for Mates Cloud; the two
// other places are said small below it. Each has a screen of its own
// (use-server.tsx, connect-mac.tsx). A build without Mates Cloud's address
// offers those two only (lib/env-cloud.ts).
//
// Mates Cloud's sign-in is its own hosted page in the system's sheet, so the
// phone offers exactly the methods the web does and holds no passwords.
// Someone new signs up in the same sheet and makes their account on the
// welcome screen next (components/welcome.tsx).
//
// A picture in a rounded panel, the claim on its sky in the display face, and
// a mate on its phone rising from it: the penguin. Each edition has its own
// picture (assets/images/sign-in.jpg, EDITIONS.md).

/** The site's ink: the photo is light whatever the phone's appearance. */
const PHOTO_INK = "#10121a";
const PHOTO_INK_SOFT = "#3d404b";
const FACE = 168;

export default function SignIn() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { connection } = useConnection();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Still connected, and signed out by the server: the way back in comes first.
  const own = connection?.kind === "server" ? connection : null;

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      // The root layout swaps this screen for the app once the phone is
      // connected; a dismissed sheet just returns here.
      if (await signInToCloud()) await connect({ kind: "cloud" });
    } catch {
      setError("Could not sign in. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const toServer = { label: "Use my own server", go: () => router.push("/use-server") };
  const toMac = { label: "Connect to my Mac", go: () => router.push("/connect-mac") };
  const main = own
    ? { label: `Sign in to ${own.name}`, go: () => router.push({ pathname: "/use-server", params: { url: own.appUrl } }) }
    : CLOUD
      ? { label: "Sign in", go: () => void signIn() }
      : toServer;
  const others = [
    ...(own && CLOUD ? [{ label: "Use Mates Cloud", go: () => void signIn() }] : []),
    ...(own ? [{ ...toServer, label: "Use another server" }] : CLOUD ? [toServer] : []),
    toMac,
  ];
  const pages = [
    { label: "Terms of Service", url: TERMS_URL },
    { label: "Privacy Policy", url: PRIVACY_URL },
  ].filter(({ url }) => url);

  return (
    <View style={[styles.screen, { backgroundColor: theme.background, paddingTop: insets.top, paddingBottom: insets.bottom + space.lg }]}>
      {/* The wordmark stands on the page above the photo, as in the site's bar. */}
      <View style={styles.bar}>
        <MatesWordmark height={22} />
      </View>
      <View style={styles.panel}>
        <Image source={require("../../assets/images/sign-in.jpg")} resizeMode="cover" style={styles.photo} />
        <View style={styles.sky}>
          <View style={styles.pill}>
            <Text style={styles.pillText}>Meet your AI teammates</Text>
          </View>
          <Text style={styles.title}>AI teammates that do real work.</Text>
          <Text style={styles.subline}>Talk to your mates wherever you are.</Text>
        </View>
        <Image source={CHARACTER_PORTRAITS.penguin.phone} style={styles.mate} accessibilityLabel="A mate on the phone" />
      </View>

      <View style={styles.actions}>
        {error ? (
          <Text accessibilityRole="alert" style={[styles.note, { color: theme.danger }]}>
            {error}
          </Text>
        ) : null}
        <Button label={main.label} onPress={main.go} busy={busy} />
        <View style={styles.ways}>
          {others.map(({ label, go }) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              disabled={busy}
              onPress={go}
              style={({ pressed }) => [styles.way, pressed && { opacity: 0.6 }]}>
              <Text style={[styles.wayLabel, { color: theme.ink }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
        {pages.length ? (
          <View style={styles.links}>
            {pages.map(({ label, url }) => (
              <Text key={label} accessibilityRole="link" onPress={() => openPage(url)} style={[styles.note, styles.link, { color: theme.inkFaint }]}>
                {label}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: { height: 48, alignItems: "center", justifyContent: "center" },
  // Inset from the screen's edge as the site's panel is from the page's.
  panel: { flex: 1, marginHorizontal: space.sm, overflow: "hidden", borderRadius: 32 },
  photo: { position: "absolute", top: 0, left: 0, width: "100%", height: "100%" },
  sky: { alignItems: "center", paddingHorizontal: space.xxl, paddingTop: space.xxl * 2 },
  pill: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: 999,
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.7)",
  },
  pillText: { fontFamily: font.medium, fontSize: 13, letterSpacing: -0.13, color: PHOTO_INK },
  title: {
    marginTop: space.lg,
    fontFamily: font.display,
    fontSize: 40,
    lineHeight: 44,
    letterSpacing: -1.2,
    textAlign: "center",
    color: PHOTO_INK,
  },
  subline: { marginTop: space.md, fontFamily: font.regular, fontSize: 16, lineHeight: 23, textAlign: "center", color: PHOTO_INK_SOFT },
  // Head and shoulders, so it rises from the panel's foot: the picture's
  // own bottom edge is the panel's.
  mate: { marginTop: "auto", alignSelf: "center", width: FACE, height: FACE, marginBottom: -1 },
  actions: { gap: space.md, paddingHorizontal: space.xxl, paddingTop: space.xl },
  ways: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: space.xl },
  way: { minHeight: 44, justifyContent: "center" },
  wayLabel: { fontFamily: font.medium, fontSize: 14, lineHeight: 19 },
  links: { flexDirection: "row", justifyContent: "center", gap: space.xl },
  link: { textDecorationLine: "underline" },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, textAlign: "center" },
});
