import { useEffect, useState, type ReactElement } from "react";
// One weight at a time: the package's root bundles all twelve files.
import { FunnelSans_400Regular } from "@expo-google-fonts/funnel-sans/400Regular";
import { FunnelSans_500Medium } from "@expo-google-fonts/funnel-sans/500Medium";
import { FunnelSans_600SemiBold } from "@expo-google-fonts/funnel-sans/600SemiBold";
import { SchibstedGrotesk_500Medium } from "@expo-google-fonts/schibsted-grotesk/500Medium";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { LogBox, useColorScheme } from "react-native";
import { useAuth } from "@/lib/auth";
import { CloudAuth } from "@/lib/cloud-auth";
import { useConnection } from "@/lib/connection";
import "@/lib/leaving";
import { useTheme } from "@/lib/theme";
import { MacProvider } from "@/mac/provider";
import { WidgetsSignedOut } from "@/widgets/signed-out";

void SplashScreen.preventAutoHideAsync();

// Clerk warns on every launch that the development instance's keys are in
// use. That is true of every development build and nothing to act on, and
// the banner it raises sits over the bottom of the screen; it is silenced
// by its own text, so any other warning still shows.
//
// React Native itself warns when a native animation reports a value after
// the screen listening for it has gone, which leaving a screen mid-transition
// does. Nothing of ours listens to those values, so there is nothing to fix
// here either.
LogBox.ignoreLogs([
  "Clerk: Clerk has been loaded with development keys",
  "Sending `onAnimatedValueUpdate` with no listeners registered",
]);

/** The Mac's chats need its connection around them; the other screens do without. */
function layoutOf({ route, children }: { route: { name: string }; children: ReactElement }) {
  return route.name === "on-mac" ? <MacProvider>{children}</MacProvider> : children;
}

// Where the phone is connected (lib/connection.ts) picks what is on screen:
// the app of the person signed in to Mates Cloud or to a server, the app of
// a Mac, or the first screen, which asks where. The splash stays up until
// that is known and the typeface is loaded, so none flashes before another.
// The ways to connect are open whatever it is: a link may arrive any time,
// and they ask before they leave a place. The navigator itself stays, and
// only its screens change; what is under a guard that closes is swapped for
// the screen that is open now.
function Screens() {
  const { loaded, connection } = useConnection();
  const auth = useAuth();
  const [fontsReady] = useFonts({ FunnelSans_400Regular, FunnelSans_500Medium, FunnelSans_600SemiBold, SchibstedGrotesk_500Medium });
  const theme = useTheme();
  const scheme = useColorScheme();
  // Once shown, the screens stay: a sign-in that is not known for a moment
  // later on must not take the navigator away.
  const [ready, setReady] = useState(false);
  if (!ready && loaded && auth.loaded && fontsReady) setReady(true);
  const home = connection?.kind === "mac" ? "on-mac" : auth.person ? "(app)" : "sign-in";

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;
  // The navigators take their colours from here. A header is not given a
  // background of its own: on iOS 26 that hides a large title.
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  const navigation = {
    ...base,
    colors: {
      ...base.colors,
      background: theme.background,
      card: theme.background,
      text: theme.ink,
      border: theme.hairline,
      primary: theme.ink,
    },
  };
  return (
    <ThemeProvider value={navigation}>
      <Stack screenOptions={{ headerShown: false }} screenLayout={layoutOf}>
        <Stack.Protected guard={home === "(app)"} redirectTo={{ name: home }}>
          <Stack.Screen name="(app)" />
        </Stack.Protected>
        <Stack.Protected guard={home === "on-mac"} redirectTo={{ name: home }}>
          <Stack.Screen name="on-mac" />
        </Stack.Protected>
        <Stack.Protected guard={home === "sign-in"} redirectTo={{ name: home }}>
          <Stack.Screen name="sign-in" />
        </Stack.Protected>
        <Stack.Screen name="use-server" />
        <Stack.Screen name="connect-mac" />
      </Stack>
    </ThemeProvider>
  );
}

export default function RootLayout() {
  return (
    <>
      <CloudAuth />
      <WidgetsSignedOut />
      <StatusBar style="auto" />
      <Screens />
    </>
  );
}
