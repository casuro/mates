import { useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery } from "convex/react";
import { Button } from "@/components/button";
import { disconnect } from "@/lib/connection";
import type { ServerConnection } from "@/lib/connection-types";
import { api } from "@/lib/convex";
import { CHARACTER_PORTRAITS } from "@/lib/mascot-characters";
import { env } from "@/lib/env";
import { refusalOf } from "@/lib/refusal";
import { font, space, useTheme } from "@/lib/theme";

// What a signed-in person with no Casuro account sees: the organization
// everybody starts with, made here with the web's own mutation
// (core/organizations/main.ts ensureOwnOrganization), so it is the one a
// sign-up gets on the web - the Executive Assistant mate, the Starter
// trial, the welcome email. Once it exists the session lists it and the
// app opens. Somebody who was invited and has not opened the link yet is
// offered to join first: signing in accepts nothing for them.
export function Welcome() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const create = useMutation(api.core.organizations.main.ensureOwnOrganization);
  const join = useMutation(api.communication.emails.invites.join);
  const invitations = useQuery(api.communication.emails.invites.mine, {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (make: () => Promise<unknown>, failed: string) => {
    setBusy(true);
    setError(null);
    try {
      await make();
    } catch (e) {
      // A refusal (a blocked or throwaway address) says why, in the server's words.
      setError(refusalOf(e, failed));
      setBusy(false);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.background, paddingTop: insets.top, paddingBottom: insets.bottom + space.lg }]}>
      <View style={styles.middle}>
        <Image source={CHARACTER_PORTRAITS.penguin.laptop} style={styles.mate} accessibilityIgnoresInvertColors />
        <Text style={[styles.title, { color: theme.ink }]}>Welcome to Mates</Text>
        <Text style={[styles.body, { color: theme.inkSoft }]}>
          Your account comes with an Executive Assistant, a mate ready for your first task.
        </Text>
      </View>
      <View style={styles.actions}>
        {error ? (
          <Text accessibilityRole="alert" style={[styles.note, { color: theme.danger }]}>
            {error}
          </Text>
        ) : null}
        {invitations?.map(({ orgId, organization }) => (
          <Button
            key={orgId}
            label={`Join ${organization}`}
            onPress={() => void run(() => join({ orgId }), "Could not join. Check your connection and try again.")}
            busy={busy}
          />
        ))}
        <Button
          label="Create my account"
          kind={invitations?.length ? "quiet" : undefined}
          onPress={() => void run(() => create({}), "Could not create your account. Check your connection and try again.")}
          busy={busy}
        />
        <Button label="Sign out" kind="quiet" onPress={() => void disconnect()} />
        <Text style={[styles.note, { color: theme.inkFaint }]}>Setting up a team? Do that at {new URL(env.appUrl).host}.</Text>
      </View>
    </View>
  );
}

/** Signed in to a server that has no seat for this person any more. Nobody makes one for themselves there: its admin invites them. */
export function NoSeat({ server }: { server: ServerConnection }) {
  const theme = useTheme();
  return (
    <View style={[styles.screen, styles.center, { backgroundColor: theme.background }]}>
      <Text style={[styles.heading, { color: theme.ink }]}>{`You are not on ${server.name} any more`}</Text>
      <Text style={[styles.body, { color: theme.inkSoft }]}>Ask its admin for an invitation.</Text>
      <View style={[styles.actions, styles.narrow]}>
        <Button label="Sign out" kind="quiet" onPress={() => void disconnect()} />
      </View>
    </View>
  );
}

/** The first sync of a new person failed: nothing to show until it is tried again. */
export function SyncFailed({ retry }: { retry(): void }) {
  return <TryAgain title="Couldn't set up your account" retry={retry} leave="Sign out" />;
}

/** Signed in, and the place does not answer. Leaving it is how to pick another. */
export function Unreachable({ place, retry }: { place: string; retry(): void }) {
  return <TryAgain title={`Can't reach ${place}`} retry={retry} leave="Sign out and switch" />;
}

function TryAgain({ title, retry, leave }: { title: string; retry(): void; leave: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.screen, styles.center, { backgroundColor: theme.background }]}>
      <Text style={[styles.heading, { color: theme.ink }]}>{title}</Text>
      <Text style={[styles.body, { color: theme.inkSoft }]}>Check your connection and try again.</Text>
      <View style={[styles.actions, styles.narrow]}>
        <Button label="Try again" onPress={retry} />
        <Button label={leave} kind="quiet" onPress={() => void disconnect()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: space.xxl },
  center: { justifyContent: "center", alignItems: "center", gap: space.md },
  middle: { flex: 1, justifyContent: "center", alignItems: "center", gap: space.md },
  mate: { width: 168, height: 168, marginBottom: space.sm },
  title: { fontFamily: font.display, fontSize: 34, lineHeight: 38, letterSpacing: -1, textAlign: "center" },
  heading: { fontFamily: font.semibold, fontSize: 20, lineHeight: 26, textAlign: "center" },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 23, textAlign: "center", maxWidth: 320 },
  actions: { gap: space.md },
  narrow: { alignSelf: "stretch", marginTop: space.lg },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, textAlign: "center" },
});
