import { useMemo } from "react";
import { FlatList, Linking, StyleSheet, Text, View } from "react-native";
import { useQuery } from "convex/react";
import { Button } from "@/components/button";
import { AppListCard, AppListGhost } from "@/components/home/app-list-card";
import { api } from "@/lib/convex";
import { env } from "@/lib/env";
import { useAccount } from "@/lib/session";
import { font, space, useTheme } from "@/lib/theme";

// The apps the signed-in person made, the last worked on first. Building
// and managing one happens on the web: each card leads out of this app.

function Gap() {
  return <View style={styles.gap} />;
}

export default function Apps() {
  const theme = useTheme();
  const account = useAccount();
  // The list refuses an account without Apps, so it is asked for only once
  // this says the account has it.
  const enabled = useQuery(api.microApps.flag.enabled, { organizationId: account._id });
  const listed = useQuery(api.microApps.apps.list, enabled ? { organizationId: account._id } : "skip");
  // A server from before `mine` cannot say whose an app is. Neither
  // everyone's apps nor "No apps yet" would be true then, so the way to
  // them on the web stands in.
  const unknown = (listed ?? []).some((app) => (app as { mine?: boolean }).mine === undefined);
  const apps = useMemo(
    () => (listed ?? []).filter((app) => app.mine === true).sort((a, b) => b.updatedAt - a.updatedAt),
    [listed],
  );
  const loading = enabled === undefined || (enabled && listed === undefined);

  return (
    <FlatList
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.list}
      data={apps}
      keyExtractor={(app) => app._id}
      renderItem={({ item }) => <AppListCard app={item} />}
      ItemSeparatorComponent={Gap}
      // A card is most of a screen's width of picture: few at a time.
      initialNumToRender={4}
      windowSize={7}
      ListEmptyComponent={
        loading ? (
          <View accessible accessibilityLabel="Loading" style={styles.ghosts}>
            {[0, 1, 2].map((i) => (
              <AppListGhost key={i} />
            ))}
          </View>
        ) : (
          <View style={styles.empty}>
            {unknown ? (
              <Button
                label="Open apps on the web"
                kind="quiet"
                onPress={() => void Linking.openURL(`${env.appUrl}/apps`).catch(() => undefined)}
              />
            ) : (
              <Text style={[styles.emptyTitle, { color: theme.ink }]}>{enabled ? "No apps yet" : "Apps is not available"}</Text>
            )}
          </View>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.md, paddingTop: space.md, paddingBottom: space.xxl },
  gap: { height: space.md },
  ghosts: { gap: space.md },
  empty: { alignItems: "center", paddingTop: 96, paddingHorizontal: space.xxl },
  emptyTitle: { fontFamily: font.medium, fontSize: 20, textAlign: "center" },
});
