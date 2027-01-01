import { useState } from "react";
import { ActionSheetIOS, Alert, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useMutation } from "convex/react";
import { Stack, useRouter } from "expo-router";
// One icon at a time; the types for this path come from tsconfig.json.
import { DotsThreeIcon } from "phosphor-react-native/src/icons/DotsThree";
import { Button } from "@/components/button";
import { Middle, PlusButton } from "@/components/projects/parts";
import { api, type Id } from "@/lib/convex";
import { BOARD_LIMITS, type Project } from "@/lib/projects";
import { refusalOf } from "@/lib/refusal";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";
import { useProjects } from "@/lib/use-projects";

// The projects the person sees, as the web's sidebar lists them: each opens
// its cards, with how many wait for them.

const idOf = (project: Project) => project._id as Id<"mateProjects">;

export default function Projects() {
  const theme = useTheme();
  const router = useRouter();
  const account = useAccount();
  const projects = useProjects(account._id);
  const rename = useMutation(api.mates.projects.rename);
  const archive = useMutation(api.mates.projects.archive);
  // The one just archived: nothing else lists it, so this is the way back.
  const [away, setAway] = useState<Project | null>(null);

  const askName = (project: Project) =>
    Alert.prompt(
      "Rename project",
      undefined,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Save",
          onPress: (typed?: string) => {
            const name = (typed ?? "").trim().slice(0, BOARD_LIMITS.PROJECT_NAME_MAX);
            if (!name || name === project.name) return;
            rename({ projectId: idOf(project), name }).catch((e: unknown) => Alert.alert("Not renamed", refusalOf(e, "Check your connection and try again.")));
          },
        },
      ],
      "plain-text",
      project.name,
    );

  const putAway = (project: Project) =>
    archive({ projectId: idOf(project), archived: true }).then(
      () => setAway(project),
      (e: unknown) => Alert.alert("Not archived", refusalOf(e, "Check your connection and try again.")),
    );

  const bringBack = (project: Project) =>
    archive({ projectId: idOf(project), archived: false }).then(
      () => setAway(null),
      (e: unknown) => Alert.alert("Not brought back", refusalOf(e, "Check your connection and try again.")),
    );

  const manage = (project: Project) => {
    const options = ["Rename", ...(project.isDefault ? [] : ["Archive"]), "Cancel"];
    ActionSheetIOS.showActionSheetWithOptions({ title: project.name, options, cancelButtonIndex: options.length - 1 }, (index) => {
      if (options[index] === "Rename") askName(project);
      else if (options[index] === "Archive") void putAway(project);
    });
  };

  const add = () => router.push("/new-project");
  if (projects === undefined) return <Middle />;
  if (projects instanceof Error) return <Middle words="Could not load your projects" />;
  return (
    <>
      <Stack.Screen options={{ headerRight: () => <PlusButton label="New project" onPress={add} /> }} />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={styles.list}
        data={projects}
        keyExtractor={(project) => project._id}
        ListHeaderComponent={
          away ? (
            <View accessibilityLiveRegion="polite" style={[styles.away, { backgroundColor: theme.muted }]}>
              <Text numberOfLines={2} style={[styles.awayText, { color: theme.ink }]}>
                {away.name} is archived
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`Undo archiving ${away.name}`} onPress={() => void bringBack(away)} style={styles.undo}>
                <Text style={[styles.name, { color: theme.ink }]}>Undo</Text>
              </Pressable>
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={[styles.emptyTitle, { color: theme.ink }]}>No projects yet</Text>
            <Button label="New project" onPress={add} />
          </View>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={item.needsYou ? `${item.name}, ${item.needsYou} waiting for you` : item.name}
              onPress={() => router.push({ pathname: "/project/[projectId]", params: { projectId: item._id } })}
              style={({ pressed }) => [styles.open, pressed && { backgroundColor: theme.muted }]}>
              <Text numberOfLines={2} style={[styles.name, styles.grow, { color: theme.ink }]}>
                {item.name}
              </Text>
              {item.needsYou > 0 ? (
                <View style={[styles.badge, { backgroundColor: theme.warning }]}>
                  <Text maxFontSizeMultiplier={1.4} style={styles.count}>
                    {item.needsYou > 99 ? "99+" : item.needsYou}
                  </Text>
                </View>
              ) : null}
            </Pressable>
            {item.inbox ? (
              <View style={styles.more} />
            ) : (
              <Pressable accessibilityRole="button" accessibilityLabel={`${item.name} options`} onPress={() => manage(item)} style={styles.more}>
                <DotsThreeIcon size={22} color={theme.inkSoft} weight="bold" />
              </Pressable>
            )}
          </View>
        )}
      />
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.sm, paddingTop: space.sm, paddingBottom: space.xxl },
  row: { flexDirection: "row", alignItems: "center" },
  open: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 56, paddingHorizontal: space.md, paddingVertical: space.md, borderRadius: radius.md },
  grow: { flex: 1 },
  name: { fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
  badge: { minWidth: 22, minHeight: 22, borderRadius: 11, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
  // Dark on the yellow in both themes.
  count: { fontFamily: font.semibold, fontSize: 12, lineHeight: 16, color: "#10121a" },
  more: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  away: { flexDirection: "row", alignItems: "center", borderRadius: radius.md, paddingLeft: space.lg, marginHorizontal: space.sm, marginBottom: space.sm },
  awayText: { flex: 1, fontFamily: font.regular, fontSize: 15, lineHeight: 20, paddingVertical: space.md },
  undo: { minHeight: 48, paddingHorizontal: space.lg, justifyContent: "center" },
  empty: { alignItems: "center", gap: space.lg, paddingTop: 96 },
  emptyTitle: { fontFamily: font.medium, fontSize: 20 },
});
