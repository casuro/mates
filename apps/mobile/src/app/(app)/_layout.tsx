import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Stack } from "expo-router";
import { AiNotice } from "@/components/ai-notice";
import { SyncFailed, Welcome } from "@/components/welcome";
import { usePush } from "@/lib/push";
import { SessionProvider, useSession } from "@/lib/session";
import { font, useTheme } from "@/lib/theme";

// Everything behind sign-in. Screens render only once an account is
// settled, so each can take useAccount() for granted.
function Screens() {
  const session = useSession();
  const theme = useTheme();
  usePush();

  if (session.status === "loading") {
    return (
      <View style={[styles.center, { backgroundColor: theme.background }]}>
        <ActivityIndicator color={theme.inkFaint} />
      </View>
    );
  }

  if (session.status === "sync_failed") return <SyncFailed retry={session.retry} />;
  if (session.status === "no_account") return <Welcome />;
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

export default function AppLayout() {
  return (
    <SessionProvider>
      <Screens />
    </SessionProvider>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
});
