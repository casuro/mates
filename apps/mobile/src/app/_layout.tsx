import { useEffect } from "react";
import { ClerkProvider, useAuth } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
// One weight at a time: the package's root bundles all twelve files.
import { FunnelSans_400Regular } from "@expo-google-fonts/funnel-sans/400Regular";
import { FunnelSans_500Medium } from "@expo-google-fonts/funnel-sans/500Medium";
import { FunnelSans_600SemiBold } from "@expo-google-fonts/funnel-sans/600SemiBold";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { SchibstedGrotesk_500Medium } from "@expo-google-fonts/schibsted-grotesk/500Medium";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { LogBox, useColorScheme } from "react-native";
import { convex } from "@/lib/convex";
import { env } from "@/lib/env";
import { useTheme } from "@/lib/theme";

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

// Signed in, the app; signed out, the sign-in screen. The splash stays up
// until Clerk has read its saved session and the typeface is loaded, so
// neither screen flashes before the other.
function Screens() {
  const { isLoaded, isSignedIn } = useAuth();
  const [fontsReady] = useFonts({ FunnelSans_400Regular, FunnelSans_500Medium, FunnelSans_600SemiBold, SchibstedGrotesk_500Medium });
  const theme = useTheme();
  const scheme = useColorScheme();
  const ready = isLoaded && fontsReady;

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
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Protected guard={Boolean(isSignedIn)}>
          <Stack.Screen name="(app)" />
        </Stack.Protected>
        <Stack.Protected guard={!isSignedIn}>
          <Stack.Screen name="sign-in" />
        </Stack.Protected>
      </Stack>
    </ThemeProvider>
  );
}

export default function RootLayout() {
  return (
    <ClerkProvider publishableKey={env.clerkPublishableKey} tokenCache={tokenCache}>
      <ConvexProviderWithClerk client={convex} useAuth={useAuth}>
        <StatusBar style="auto" />
        <Screens />
      </ConvexProviderWithClerk>
    </ClerkProvider>
  );
}
