import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/button";
import { disconnect } from "@/lib/connection";
import { font, radius, space, useTheme } from "@/lib/theme";
import { useMac } from "./provider";

// Shown once for each pairing, before the app (App Store guideline
// 5.1.2(i)), as components/ai-notice.tsx is for an account: what the person
// sends a mate on their Mac goes from there to the company behind the plan it
// runs on. Kept with the pairing (device.ts); without it the session sends a
// mate nothing (session.ts), and the only other way is out.

const SENT = [
  "The messages and answers you write to a mate.",
  "What a mate reads for you while it works, such as the pages it opens and the files you let it use on your Mac.",
];

export function MacAiNotice() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const mac = useMac();
  const [busy, setBusy] = useState<"agree" | "leave" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const agree = async () => {
    setBusy("agree");
    setError(null);
    try {
      await mac.agree();
    } catch {
      setError("Could not save your answer. Try again.");
      setBusy(null);
    }
  };
  const leave = () => {
    setBusy("leave");
    void disconnect();
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.background, paddingTop: insets.top, paddingBottom: insets.bottom + space.lg }]}>
      <ScrollView contentContainerStyle={styles.page}>
        <Text accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>
          Your mates use AI models from other companies
        </Text>
        <Text style={[styles.body, { color: theme.inkSoft }]}>
          What you write here goes encrypted to your Mac. The mates there run on your own Claude or ChatGPT plan, so your Mac sends the following
          to the company behind it, Anthropic for Claude or OpenAI for ChatGPT:
        </Text>
        <View style={[styles.card, { backgroundColor: theme.muted }]}>
          {SENT.map((line) => (
            <Text key={line} style={[styles.body, { color: theme.ink }]}>
              {`•  ${line}`}
            </Text>
          ))}
        </View>
        <Text style={[styles.body, { color: theme.inkSoft }]}>
          They process it to produce the reply, under the terms of your plan. You choose each mate&apos;s plan on your Mac.
        </Text>
        <Text style={[styles.body, { color: theme.inkSoft }]}>
          A mate that you also have in Mates Cloud may work there instead. The same then goes to Mates Cloud, and from there to the company that makes
          the model it uses, such as Anthropic, OpenAI or Google.
        </Text>
        <Text style={[styles.body, { color: theme.inkSoft }]}>
          Notifications pass through Expo and Apple on their way here. They carry your mate&apos;s name, and what it says only if you turn that on.
        </Text>
      </ScrollView>
      <View style={styles.actions}>
        {error ? (
          <Text accessibilityRole="alert" style={[styles.note, { color: theme.danger }]}>
            {error}
          </Text>
        ) : null}
        <Button label="Agree and continue" onPress={() => void agree()} busy={busy === "agree"} disabled={busy !== null} />
        <Button label="Disconnect" kind="quiet" onPress={leave} busy={busy === "leave"} disabled={busy !== null} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: space.xxl },
  page: { flexGrow: 1, justifyContent: "center", gap: space.lg, paddingVertical: space.xxl },
  title: { fontFamily: font.display, fontSize: 30, lineHeight: 35, letterSpacing: -0.8 },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  card: { gap: space.md, padding: space.lg, borderRadius: radius.card - 4 },
  actions: { gap: space.md },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, textAlign: "center" },
});
