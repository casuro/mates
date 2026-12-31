import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useQueries } from "convex/react";
import { Stack } from "expo-router";
import { AiNotice } from "@/components/ai-notice";
import { NoSeat, SyncFailed, Welcome } from "@/components/welcome";
import { useOwnServer } from "@/lib/connection";
import type { ServerConnection } from "@/lib/connection-types";
import { api } from "@/lib/convex";
import { ConvexHere } from "@/lib/convex-provider";
import { usePush } from "@/lib/push";
import { sessionOn } from "@/lib/server-auth";
import { SessionProvider, useSession } from "@/lib/session";
import { font, useTheme } from "@/lib/theme";

// Everything behind sign-in. Screens render only once an account is
// settled, so each can take useAccount() for granted.
function Screens() {
  const session = useSession();
  const theme = useTheme();
  const own = useOwnServer();
  usePush();

  if (session.status === "loading") {
    return (
      <View style={[styles.center, { backgroundColor: theme.background }]}>
        <ActivityIndicator color={theme.inkFaint} />
      </View>
    );
  }

  if (session.status === "sync_failed") return <SyncFailed retry={session.retry} />;
  if (session.status === "no_account") return own ? <NoSeat server={own} /> : <Welcome />;
  // Before anything is sent to a mate: the person agrees to where it goes.
  if (session.user.aiConsentAt === undefined) return <AiNotice />;

  return (
    <Stack
      screenOptions={{
        headerShadowVisible: false,
        headerTintColor: theme.ink,
        headerTitleStyle: { fontFamily: font.medium, color: theme.ink },
        headerLargeTitleStyle: { fontFamily: font.semibold, color: theme.ink },
      }}>
      <Stack.Screen name="index" options={{ title: "Mates" }} />
      <Stack.Screen name="mate/[mateId]" options={{ title: "", headerBackButtonDisplayMode: "minimal" }} />
      <Stack.Screen name="channel/[channelId]" options={{ title: "", headerBackButtonDisplayMode: "minimal" }} />
      <Stack.Screen name="account" options={{ title: "Account", headerBackButtonDisplayMode: "minimal" }} />
      <Stack.Screen name="profile" options={{ title: "Your account", headerBackButtonDisplayMode: "minimal" }} />
      <Stack.Screen name="organizations" options={{ title: "Organizations", headerBackButtonDisplayMode: "minimal" }} />
      <Stack.Screen name="usage" options={{ title: "Usage", headerBackButtonDisplayMode: "minimal" }} />
      <Stack.Screen name="models" options={{ title: "Models", headerBackButtonDisplayMode: "minimal" }} />
      <Stack.Screen name="notifications" options={{ title: "Notifications", headerBackButtonDisplayMode: "minimal" }} />
      <Stack.Screen name="new-mate" options={{ title: "New mate", headerBackButtonDisplayMode: "minimal" }} />
      <Stack.Screen
        name="apps"
        // The apps' pictures are any colour: under the soft edge a bright one takes the title with it.
        options={{
          title: "Apps",
          headerBackButtonDisplayMode: "minimal",
          headerStyle: { backgroundColor: theme.background },
          scrollEdgeEffects: { top: "hidden" },
        }}
      />
      <Stack.Screen name="plugins" options={{ title: "Plugins", headerBackButtonDisplayMode: "minimal" }} />
    </Stack>
  );
}

/**
 * A server of somebody's own says when this phone's session was ended there:
 * signed out from another device, another password, or somebody removed. It
 * is asked itself then, and only its answer signs the phone out.
 */
function StillSignedIn({ server }: { server: ServerConnection }) {
  // An error and not a crash on an older server, which does not have the question.
  const { here } = useQueries({ here: { query: api.team.server.here, args: {} } }) as { here: unknown };
  useEffect(() => {
    if (here === false) void sessionOn(server).check();
  }, [here, server]);
  return null;
}

export default function AppLayout() {
  const own = useOwnServer();
  return (
    <ConvexHere>
      {own ? <StillSignedIn server={own} /> : null}
      <SessionProvider>
        <Screens />
      </SessionProvider>
    </ConvexHere>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
});
