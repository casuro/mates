import { useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useHostedAuth } from "@clerk/expo/hosted-auth";
import { Button } from "@/components/button";
import { MatesWordmark } from "@/components/mates-wordmark";
import { PRIVACY_URL, TERMS_URL, openPage } from "@/lib/links";
import { CHARACTER_PORTRAITS } from "@/lib/mascot-characters";
import { font, space, useTheme } from "@/lib/theme";

// Sign-in is Clerk's own hosted page in the system's sign-in sheet, so the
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
  const { startHostedAuth } = useHostedAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      // A finished sign-in activates the session, and the root layout swaps
      // this screen for the app; a dismissed sheet just returns here.
      await startHostedAuth({ mode: "sign-in" });
    } catch {
      setError("Could not sign in. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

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
        <Button label="Sign in" onPress={signIn} busy={busy} />
        <View style={styles.links}>
          <Text accessibilityRole="link" onPress={() => openPage(TERMS_URL)} style={[styles.note, styles.link, { color: theme.inkFaint }]}>
            Terms of Service
          </Text>
          <Text accessibilityRole="link" onPress={() => openPage(PRIVACY_URL)} style={[styles.note, styles.link, { color: theme.inkFaint }]}>
            Privacy Policy
          </Text>
        </View>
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
  links: { flexDirection: "row", justifyContent: "center", gap: space.xl },
  link: { textDecorationLine: "underline" },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, textAlign: "center" },
});
