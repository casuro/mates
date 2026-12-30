import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import type { FunctionReturnType } from "convex/server";
// One icon at a time; the types for these paths come from tsconfig.json.
import { ArrowSquareOutIcon } from "phosphor-react-native/src/icons/ArrowSquareOut";
import { appCardFrame, AppWindow } from "@/components/app-window";
import type { api } from "@/lib/convex";
import { env } from "@/lib/env";
import { font, useTheme } from "@/lib/theme";

// One of the person's apps, as the web draws an app in a chat
// (apps/web/src/components/mates/app-chat-card.tsx): a small window with
// its picture, then its name and how it stands. Opens outside this app.

export { AppGhost as AppListGhost } from "@/components/app-window";

export type ListedApp = FunctionReturnType<typeof api.microApps.apps.list>[number];

/** How the app stands, in one word. */
function standing(app: ListedApp): string {
  if (app.status === "live") return app.visibility === "public" ? "Public" : "Published";
  return app.status === "paused" ? "Paused" : "Draft";
}

/**
 * Opens a published app at its own address, any other at its page on the
 * web. In the person's browser and not the in-app one: a private app and
 * the web app both ask who is there, and the browser is where the person
 * is signed in; the in-app one keeps cookies of its own.
 */
function open(app: ListedApp): void {
  const url = app.status === "live" && app.url ? app.url : `${env.appUrl}/apps/${app._id}`;
  void Linking.openURL(url).catch(() => undefined);
}

export function AppListCard({ app }: { app: ListedApp }) {
  const theme = useTheme();
  const stands = standing(app);
  const address = app.url?.replace(/^https?:\/\//, "") ?? app.name;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${app.name}, ${stands}`}
      accessibilityHint="Opens in your browser"
      onPress={() => open(app)}
      style={({ pressed }) => [appCardFrame.card, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
      <AppWindow title={address} coverUrl={app.coverUrl ?? null} state="still" />
      <View style={appCardFrame.foot}>
        <View style={appCardFrame.text}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
            {app.name}
          </Text>
          <View style={styles.standing}>
            <View style={[styles.standingDot, { backgroundColor: app.status === "live" ? theme.positive : theme.inkFaint }]} />
            <Text numberOfLines={1} style={[styles.standingText, { color: theme.inkSoft }]}>
              {stands}
            </Text>
          </View>
        </View>
        <ArrowSquareOutIcon size={20} color={theme.inkSoft} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  name: { fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
  standing: { flexDirection: "row", alignItems: "center", gap: 6 },
  standingDot: { width: 6, height: 6, borderRadius: 3 },
  standingText: { flexShrink: 1, fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
});
