import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation } from "convex/react";
import { Button } from "@/components/button";
import { disconnect, useOwnServer } from "@/lib/connection";
import { api } from "@/lib/convex";
import { PRIVACY_URL, openPage } from "@/lib/links";
import { font, radius, space, useTheme } from "@/lib/theme";

// Shown once, before the app, to a person who has not agreed yet (App
// Store guideline 5.1.2(i)): what they send a mate goes to third-party AI
// providers, said plainly, with their agreement recorded on their user
// (users.aiConsentAt). Without it there is no app to use, only the way out.
// On a server of somebody's own it is that server which sends it, with the
// keys of whoever runs it, and it keeps the rest: the privacy policy of
// Mates Cloud says nothing about it.

const SENT = [
  "The messages you write to a mate, and the photos and files you attach.",
  "What a mate reads for you while it works: pages it opens, and data from the plugins you connect, such as email or calendar.",
  "What you say on a voice call with a mate. Your voice always goes to OpenAI, whichever model the mate runs on.",
];

const NOTICES = "What a notification on this phone says. It passes through Expo and Apple on its way here.";

export function AiNotice() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const accept = useMutation(api.core.users.main.acceptAiNotice);
  const own = useOwnServer();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agree = async () => {
    setBusy(true);
    setError(null);
    try {
      await accept({});
    } catch {
      setError("Could not save your answer. Check your connection and try again.");
      setBusy(false);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.background, paddingTop: insets.top, paddingBottom: insets.bottom + space.lg }]}>
      <ScrollView contentContainerStyle={styles.page}>
        <Text style={[styles.title, { color: theme.ink }]}>Your mates use AI models from other companies</Text>
        <Text style={[styles.body, { color: theme.inkSoft }]}>
          {`To answer you, ${own ? own.name : "Mates"} sends the following to the company that makes the model your mate runs on, such as Anthropic, OpenAI or Google, directly or through a routing service such as OpenRouter:`}
        </Text>
        <View style={[styles.card, { backgroundColor: theme.muted }]}>
          {(own ? [...SENT, NOTICES] : SENT).map((line) => (
            <Text key={line} style={[styles.body, { color: theme.ink }]}>
              {`•  ${line}`}
            </Text>
          ))}
        </View>
        <Text style={[styles.body, { color: theme.inkSoft }]}>
          {own
            ? "They process it to produce the reply. You choose each mate's model. Your chats and files are kept on this server, by whoever runs it: ask them how they handle it. You can delete your account there at any time from the Account screen."
            : "They process it to produce the reply. You choose each mate's model, and can delete your account and its data at any time from the Account screen."}
        </Text>
        {own || !PRIVACY_URL ? null : (
          <Text accessibilityRole="link" onPress={() => openPage(PRIVACY_URL)} style={[styles.body, styles.link, { color: theme.ink }]}>
            Read the privacy policy
          </Text>
        )}
      </ScrollView>
      <View style={styles.actions}>
        {error ? (
          <Text accessibilityRole="alert" style={[styles.note, { color: theme.danger }]}>
            {error}
          </Text>
        ) : null}
        <Button label="Agree and continue" onPress={agree} busy={busy} />
        <Button label="Sign out" kind="quiet" onPress={() => void disconnect()} />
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
  link: { textDecorationLine: "underline" },
  actions: { gap: space.md },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, textAlign: "center" },
});
