import { useMemo, useState } from "react";
import { ActionSheetIOS, Image, Pressable, SectionList, StyleSheet, Text, View } from "react-native";
import { useMutation, useQuery } from "convex/react";
import * as WebBrowser from "expo-web-browser";
import { usePerson } from "@/lib/auth";
import { useOwnServer } from "@/lib/connection";
import { api, type Doc } from "@/lib/convex";
import { env } from "@/lib/env";
import { PLUGIN_CATALOG, PLUGIN_CATEGORIES, type CatalogPlugin } from "@/lib/plugin-catalog";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme, type Theme } from "@/lib/theme";

// What the owner's mates are connected to, and what else they can be, as
// the web's plugin browser lists it (plugin-browser.tsx): the plugins added
// first, then the catalog by category, each row saying Add, Added or Soon.
// The catalog is baked into the app (scripts/bake-plugins.ts); what is
// added, and whether a sign-in still holds, is read live.
//
// A plugin that needs a sign-in is signed in to through the web app, which
// holds each product's OAuth: its connect page opens in the system's
// sign-in sheet, and the list here updates when it is done. On a server of
// somebody's own that page is told who is asking: signed out there, it signs
// them in first, and it refuses to connect for somebody else.

type Row = Doc<"matePlugins"> & { connected: boolean };
type Item = { plugin: CatalogPlugin; row?: Row };

function Tile({ plugin, theme }: { plugin: CatalogPlugin; theme: Theme }) {
  // A white mark, or no mark at all, sits on the plugin's own colour.
  const onTint = plugin.logoOnTint || !plugin.logo;
  return (
    <View style={[styles.tile, { backgroundColor: onTint ? plugin.tint : theme.muted }]}>
      {plugin.logo ? (
        <Image source={plugin.logo} style={styles.mark} accessibilityIgnoresInvertColors />
      ) : (
        <Text style={styles.monogram}>{plugin.name.charAt(0)}</Text>
      )}
    </View>
  );
}

export default function Plugins() {
  const theme = useTheme();
  const account = useAccount();
  const person = usePerson();
  const own = useOwnServer();
  const rows = useQuery(api.mates.plugins.list, { organizationId: account._id });
  // Plugins whose app this deployment has no credentials for read Soon.
  const unconfigured = useQuery(api.mates.plugins.unconfigured, {});
  const add = useMutation(api.mates.plugins.add);
  const remove = useMutation(api.mates.plugins.remove);
  const [error, setError] = useState<string | null>(null);

  const sections = useMemo(() => {
    const byId = new Map((rows ?? []).map((row) => [row.pluginId, row as Row]));
    const added: Item[] = PLUGIN_CATALOG.filter((plugin) => byId.has(plugin.id)).map((plugin) => ({
      plugin,
      row: byId.get(plugin.id),
    }));
    return [
      ...(added.length ? [{ title: "Added", data: added }] : []),
      ...PLUGIN_CATEGORIES.map((category) => ({
        title: category.label,
        data: PLUGIN_CATALOG.filter((plugin) => plugin.category === category.id).map((plugin) => ({
          plugin,
          row: byId.get(plugin.id),
        })),
      })).filter((section) => section.data.length > 0),
    ];
  }, [rows]);

  const soon = (plugin: CatalogPlugin) =>
    !plugin.offered || (plugin.registeredApp && (unconfigured ?? []).includes(plugin.id));

  const fail = (cause: unknown, fallback: string) =>
    setError(cause instanceof Error ? cause.message.replace(/^.*Error: /, "") : fallback);

  const signIn = (plugin: CatalogPlugin) => {
    const url = `${env.appUrl}/api/mates/plugins/${encodeURIComponent(plugin.id)}/connect?organizationId=${encodeURIComponent(account._id)}${own && person ? `&desktop=1&person=${encodeURIComponent(person.id)}` : ""}`;
    void WebBrowser.openAuthSessionAsync(url).catch(() => setError(`Could not open ${plugin.name}'s sign-in`));
  };

  const manage = ({ plugin, row }: Item) => {
    if (!row) return;
    const canSignIn = plugin.signsIn && !soon(plugin);
    const options = [...(canSignIn ? [row.connected ? "Sign in again" : "Sign in"] : []), "Remove", "Cancel"];
    ActionSheetIOS.showActionSheetWithOptions(
      { title: plugin.name, options, destructiveButtonIndex: options.indexOf("Remove"), cancelButtonIndex: options.length - 1 },
      (index) => {
        setError(null);
        if (canSignIn && index === 0) signIn(plugin);
        else if (index === options.indexOf("Remove")) {
          remove({ pluginRowId: row._id }).catch((cause: unknown) => fail(cause, `Could not remove ${plugin.name}`));
        }
      },
    );
  };

  const addPlugin = (plugin: CatalogPlugin) => {
    setError(null);
    add({ organizationId: account._id, pluginId: plugin.id })
      .then(() => {
        // Added, it still has to be signed in to before a mate can use it.
        if (plugin.signsIn) signIn(plugin);
      })
      .catch((cause: unknown) => fail(cause, `Could not add ${plugin.name}`));
  };

  return (
    <SectionList
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.list}
      stickySectionHeadersEnabled={false}
      sections={sections}
      keyExtractor={(item, index) => `${item.plugin.id}-${index}`}
      ListHeaderComponent={
        error ? (
          <Text accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>
            {error}
          </Text>
        ) : undefined
      }
      renderSectionHeader={({ section }) => (
        <Text style={[styles.heading, { color: theme.inkFaint }]}>{section.title}</Text>
      )}
      renderItem={({ item, section }) => {
        const { plugin, row } = item;
        const installed = section.title === "Added";
        const waiting = row && plugin.signsIn && !row.connected;
        return (
          <Pressable
            accessibilityRole={installed ? "button" : undefined}
            disabled={!installed}
            onPress={() => manage(item)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.muted }]}>
            <Tile plugin={plugin} theme={theme} />
            <View style={styles.text}>
              <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
                {plugin.name}
              </Text>
              <Text numberOfLines={2} style={[styles.blurb, { color: theme.inkSoft }]}>
                {installed && waiting ? "Sign in to finish connecting it." : plugin.blurb}
              </Text>
            </View>
            {installed ? (
              <Text style={[styles.state, { color: waiting ? theme.ink : theme.positive }]}>
                {waiting ? "Sign in" : "On"}
              </Text>
            ) : row ? (
              <Text style={[styles.state, { color: theme.positive }]}>Added</Text>
            ) : soon(plugin) ? (
              <Text style={[styles.state, { color: theme.inkFaint }]}>Soon</Text>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Add ${plugin.name}`}
                hitSlop={8}
                onPress={() => addPlugin(plugin)}
                style={({ pressed }) => [styles.add, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
                <Text style={[styles.addLabel, { color: theme.ink }]}>Add</Text>
              </Pressable>
            )}
          </Pressable>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.sm, paddingBottom: space.xxl },
  error: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, paddingHorizontal: space.md, paddingTop: space.md },
  heading: { fontFamily: font.regular, fontSize: 13, paddingHorizontal: space.md, paddingTop: space.xl, paddingBottom: space.xs },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 64, paddingHorizontal: space.md, paddingVertical: 10, borderRadius: 18 },
  tile: { width: 44, height: 44, borderRadius: radius.sm + 2, alignItems: "center", justifyContent: "center" },
  mark: { width: 26, height: 26 },
  monogram: { fontFamily: font.semibold, fontSize: 18, color: "#ffffff" },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
  blurb: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  state: { fontFamily: font.medium, fontSize: 13 },
  add: { height: 32, paddingHorizontal: 14, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
  addLabel: { fontFamily: font.medium, fontSize: 14 },
});
