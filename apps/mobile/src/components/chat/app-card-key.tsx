import { useEffect, useRef, useState } from "react";
import { Alert, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useMutation } from "convex/react";
import { CardButton, openOutside, problem } from "./app-card-button";
import { api, type Id } from "@/lib/convex";
import { env } from "@/lib/env";
import { font, radius, space, useTheme } from "@/lib/theme";

/** A key the app reads and does not have yet, as microApps.forMates.card lists it. */
export interface MissingKey {
  name: string;
  description: string | null;
  sentTo: string | null;
  preview: boolean;
  live: boolean;
  /** The host a key that is there was given for, when the app now sends it to another. */
  givenFor?: string;
}

// One key the app needs, typed into the card and saved straight to Casuro,
// as the web's card does it: the mate never sees it, and it is not kept
// here past the save.
export function KeyField({ appId, missing, onTyping }: { appId: Id<"microApps">; missing: MissingKey; onTyping?(): void }) {
  const theme = useTheme();
  const setSecret = useMutation(api.microApps.secrets.setSecret);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  // The list is told once the keyboard has taken its room, so the field can
  // be brought above it.
  const waiting = useRef<{ remove(): void } | null>(null);
  const stopWaiting = () => {
    waiting.current?.remove();
    waiting.current = null;
  };
  useEffect(() => stopWaiting, []);
  const focused = () => {
    stopWaiting();
    if (Keyboard.isVisible()) {
      onTyping?.();
      return;
    }
    waiting.current = Keyboard.addListener("keyboardDidShow", () => {
      stopWaiting();
      onTyping?.();
    });
  };

  // A key with no declared service is readable inside the preview: the
  // Secrets page explains that and takes a test value for it.
  if (!missing.sentTo) {
    return (
      <Pressable accessibilityRole="link" onPress={() => openOutside(`${env.appUrl}/apps/${appId}/secrets`)} style={styles.link}>
        <Text style={[styles.label, styles.underlined, { color: theme.ink, textDecorationColor: theme.inkFaint }]}>
          Add {missing.name} in Secrets
        </Text>
      </Pressable>
    );
  }

  const save = async () => {
    const clean = value.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      for (const where of ["preview", "live"] as const) {
        if (!missing[where]) await setSecret({ appId, space: where, name: missing.name, value: clean, sentTo: missing.sentTo });
      }
      setValue("");
    } catch (error) {
      Alert.alert("Not saved", problem(error, "Could not save it."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <Text style={[styles.label, { color: theme.inkSoft }]}>
        <Text style={[styles.name, { color: theme.ink }]}>{missing.name}</Text>
        {missing.description ? `: ${missing.description}` : ""}
      </Text>
      <View style={styles.row}>
        <TextInput
          value={value}
          onChangeText={setValue}
          onFocus={focused}
          onBlur={stopWaiting}
          onSubmitEditing={() => void save()}
          accessibilityLabel={missing.name}
          placeholder={missing.givenFor ? `Now sent to ${missing.sentTo}, not ${missing.givenFor}` : `Sent only to ${missing.sentTo}`}
          placeholderTextColor={theme.inkFaint}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          textContentType="none"
          returnKeyType="done"
          selectionColor={theme.ink}
          style={[styles.input, { color: theme.ink, backgroundColor: theme.background }]}
        />
        <CardButton label="Save" accessibilityLabel={`Save ${missing.name}`} tall disabled={busy || !value.trim()} onPress={() => void save()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  link: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
  label: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  underlined: { textDecorationLine: "underline" },
  name: { fontFamily: font.medium },
  row: { marginTop: 6, flexDirection: "row", alignItems: "center", gap: space.sm },
  input: { flex: 1, minHeight: 44, borderRadius: radius.sm, paddingHorizontal: space.md, fontFamily: font.regular, fontSize: 16 },
});
