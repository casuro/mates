import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useConvex, useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Stack } from "expo-router";
import { AiNotice } from "@/components/ai-notice";
import { NoSeat, SyncFailed, Unreachable, Welcome } from "@/components/welcome";
import { placeName, useOwnServer } from "@/lib/connection";
import type { ServerConnection } from "@/lib/connection-types";
import { ConvexHere } from "@/lib/convex-provider";
import { NO_WAIT, outOfReach, secondLater } from "@/lib/patience";
import { usePush } from "@/lib/push";
import { sessionOn } from "@/lib/server-auth";
import { SessionProvider, useSession } from "@/lib/session";
import { font, useTheme } from "@/lib/theme";
import { CloudWidgets } from "@/widgets/cloud";

/**
 * Until the account is settled. A place that does not answer is still tried
 * behind the words, and the app opens when it does. `retry` tries it at once.
 */
function Loading({ place, retry }: { place: string; retry(): void }) {
  const theme = useTheme();
  const convex = useConvex();
  const [wait, setWait] = useState(NO_WAIT);
  useEffect(() => {
    const timer = setInterval(() => {
      const heard = convex.connectionState().hasEverConnected;
      setWait((was) => secondLater(was, heard));
    }, 1_000);
    return () => clearInterval(timer);
  }, [convex]);

  if (outOfReach(wait)) return <Unreachable place={place} retry={retry} />;
  return (
    <View style={[styles.center, { backgroundColor: theme.background }]}>
      <ActivityIndicator color={theme.inkFaint} />
    </View>
  );
}

// Everything behind sign-in. Screens render only once an account is
// settled, so each can take useAccount() for granted.
function Screens({ reconnect }: { reconnect(): void }) {
  const session = useSession();
  const theme = useTheme();
  const own = useOwnServer();
  usePush();

  if (session.status === "loading") return <Loading place={placeName(own ?? { kind: "cloud" })} retry={reconnect} />;
  if (session.status === "sync_failed") return <SyncFailed retry={session.retry} />;
  if (session.status === "no_account") return own ? <NoSeat server={own} /> : <Welcome />;
  // Before anything is sent to a mate: the person agrees to where it goes.
  if (session.user.aiConsentAt === undefined) return <AiNotice />;

  return (
    <>
      <CloudWidgets />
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
        <Stack.Screen name="new-channel" options={{ title: "New channel", headerBackButtonDisplayMode: "minimal" }} />
        <Stack.Screen name="join-channel" options={{ title: "Join a channel", headerBackButtonDisplayMode: "minimal" }} />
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
        <Stack.Screen name="projects" options={{ title: "Projects", headerBackButtonDisplayMode: "minimal" }} />
        <Stack.Screen name="project/[projectId]" options={{ title: "", headerBackButtonDisplayMode: "minimal" }} />
        <Stack.Screen name="card/[cardId]" options={{ title: "", headerBackButtonDisplayMode: "minimal" }} />
        <Stack.Screen name="new-project" options={{ title: "New project", headerBackButtonDisplayMode: "minimal" }} />
        <Stack.Screen name="new-card" options={{ title: "New card", headerBackButtonDisplayMode: "minimal" }} />
        <Stack.Screen name="plugins" options={{ title: "Plugins", headerBackButtonDisplayMode: "minimal" }} />
      </Stack>
    </>
  );
}

/** By its name: only a server of somebody's own has it, so not every edition's `api` does. */
const stillHere = makeFunctionReference<"query">("team/server:here");

/**
 * A server of somebody's own says when this phone's session was ended there:
 * signed out from another device, another password, or somebody removed. It
 * is asked itself then, and only its answer signs the phone out.
 */
function StillSignedIn({ server }: { server: ServerConnection }) {
  // An error and not a crash on an older server, which does not have the question.
  const { here } = useQueries({ here: { query: stillHere, args: {} } }) as { here: unknown };
  useEffect(() => {
    if (here === false) void sessionOn(server).check();
  }, [here, server]);
  return null;
}

export default function AppLayout() {
  const own = useOwnServer();
  // Another number is another connection, made at once: Convex waits longer after each try that failed.
  const [attempt, setAttempt] = useState(0);
  return (
    <ConvexHere key={attempt}>
      {own ? <StillSignedIn server={own} /> : null}
      <SessionProvider>
        <Screens reconnect={() => setAttempt((was) => was + 1)} />
      </SessionProvider>
    </ConvexHere>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
});
