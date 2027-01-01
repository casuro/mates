import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/button";
import { ScreenBar } from "@/components/screen-bar";
import { useAuth } from "@/lib/auth";
import { placeName, useConnection } from "@/lib/connection";
import { samePlace } from "@/lib/connection-core";
import type { ServerConnection } from "@/lib/connection-types";
import { forgetPerson } from "@/lib/leaving";
import { connectServer, giveUp, lookUp, signInOnPage, signInWithPassword } from "@/lib/server-auth";
import { hostOf } from "@/lib/servers";
import { font, radius, space, useTheme } from "@/lib/theme";
import { useArrived, useDone } from "@/lib/use-done";

// Connecting to a server somebody hosts themselves: its address, then what
// it calls itself, and only then its sign-in. A link (mates://server?url=)
// fills the address in and does nothing else: whoever made it, no server is
// asked anything, and no place is left, before the person has pressed.

export default function UseServer() {
  const { url } = useLocalSearchParams<{ url?: string }>();
  // Another link while this is open starts it over.
  return <Connecting key={url ?? ""} given={url ?? ""} />;
}

function Field({ label, ...props }: { label: string } & TextInputProps) {
  const theme = useTheme();
  return (
    <View>
      <Text style={[styles.label, { color: theme.inkFaint }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        placeholderTextColor={theme.inkFaint}
        style={[styles.input, { color: theme.ink, backgroundColor: theme.muted }]}
        {...props}
      />
    </View>
  );
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Try again.");

function Connecting({ given }: { given: string }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const done = useDone();
  const arrived = useArrived();
  const { connection } = useConnection();
  const { person } = useAuth();
  const [address, setAddress] = useState(given.replace(/^https:\/\//i, "").replace(/\/+$/, ""));
  const [server, setServer] = useState<ServerConnection | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Somebody who has left the screen is not signed in behind their back.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  // Where the phone is now: a Mac, or a place somebody is signed in to.
  const leaves = connection && (connection.kind === "mac" || person) ? connection : null;
  const already = server !== null && leaves !== null && samePlace(leaves, server);

  const run = async (step: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (e) {
      if (here.current) setError(messageOf(e));
    }
    if (here.current) setBusy(false);
  };

  const find = () =>
    run(async () => {
      const found = await lookUp(address);
      if (here.current) setServer(found);
    });

  const signIn = (to: ServerConnection) =>
    run(async () => {
      const opened = to.browser ? await signInOnPage(to) : await signInWithPassword(to, { email, password });
      if (!opened) return;
      if (!here.current) return giveUp(to, opened);
      setPassword("");
      await connectServer(to, opened, forgetPerson);
      if (here.current) arrived();
    });

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.screen, { backgroundColor: theme.background }]}>
      <ScreenBar title="Your own server" onClose={done} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
        {server ? (
          <>
            <Text accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>
              {already ? `Connected to ${server.name}` : `Connect to ${server.name}?`}
            </Text>
            <Text style={[styles.body, { color: theme.inkSoft }]}>{hostOf(server.appUrl)}</Text>
            {already ? (
              <Text style={[styles.body, { color: theme.inkSoft }]}>This phone is connected to this server already.</Text>
            ) : (
              <Text style={[styles.body, { color: theme.inkSoft }]}>
                Your mates and chats are on this server. Connect only if you know who runs it.
              </Text>
            )}
            {leaves && !already ? (
              <Text style={[styles.body, { color: theme.ink }]}>
                {`This phone is connected to ${placeName(leaves)} now. It leaves there, and you can connect again later.`}
              </Text>
            ) : null}
            {!already && !server.browser ? (
              <>
                <Field
                  label="Email"
                  editable={!busy}
                  value={email}
                  onChangeText={setEmail}
                  keyboardType="email-address"
                  textContentType="username"
                  autoComplete="email"
                  returnKeyType="next"
                />
                <Field
                  label="Password"
                  editable={!busy}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  textContentType="password"
                  autoComplete="current-password"
                  returnKeyType="go"
                  onSubmitEditing={() => {
                    if (email.trim() && password) void signIn(server);
                  }}
                />
              </>
            ) : null}
          </>
        ) : (
          <>
            <Text accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>
              Where is your server?
            </Text>
            <Text style={[styles.body, { color: theme.inkSoft }]}>
              Enter the address you open it at in a browser. If somebody else runs it, ask them for it.
            </Text>
            <Field
              label="Address"
              editable={!busy}
              value={address}
              onChangeText={setAddress}
              placeholder="mates.example.com"
              keyboardType="url"
              textContentType="URL"
              autoFocus={!given}
              returnKeyType="go"
              onSubmitEditing={() => {
                if (address.trim()) void find();
              }}
            />
          </>
        )}
        {error ? (
          <Text accessibilityRole="alert" style={[styles.body, { color: theme.danger }]}>
            {error}
          </Text>
        ) : null}
      </ScrollView>
      <View style={[styles.actions, { paddingBottom: insets.bottom + space.lg }]}>
        {server && already ? (
          <Button label="Done" onPress={done} />
        ) : server ? (
          <>
            <Button
              label={leaves ? `Leave ${placeName(leaves)} and connect` : "Connect"}
              onPress={() => void signIn(server)}
              busy={busy}
              disabled={!server.browser && !(email.trim() && password)}
            />
            <Button
              label="Another address"
              kind="quiet"
              disabled={busy}
              onPress={() => {
                setServer(null);
                setPassword("");
                setError(null);
              }}
            />
          </>
        ) : (
          <Button label="Continue" onPress={() => void find()} busy={busy} disabled={!address.trim()} />
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { flexGrow: 1, gap: space.md, paddingHorizontal: space.xxl, paddingVertical: space.xl },
  title: { fontFamily: font.display, fontSize: 30, lineHeight: 35, letterSpacing: -0.8 },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  label: { fontFamily: font.regular, fontSize: 13, marginTop: space.sm, marginBottom: space.sm, paddingHorizontal: space.xs },
  input: { fontFamily: font.regular, fontSize: 16, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: 14 },
  actions: { gap: space.md, paddingHorizontal: space.xxl, paddingTop: space.md },
});
