import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useMutation } from "convex/react";
import { useRouter } from "expo-router";
import { Button } from "@/components/button";
import { api } from "@/lib/convex";
import { BOARD_LIMITS, type BoardVisibility } from "@/lib/projects";
import { refusalOf } from "@/lib/refusal";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";

// A new project, as the web's dialog makes one (new-project-dialog.tsx): its name, and who sees it.

const AUDIENCES: { value: BoardVisibility; label: string }[] = [
  { value: "team", label: "Team" },
  { value: "me", label: "Only me" },
];

export default function NewProject() {
  const theme = useTheme();
  const router = useRouter();
  const account = useAccount();
  const create = useMutation(api.mates.projects.create);
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<BoardVisibility>("team");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = name.trim().length > 0;

  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      const projectId = await create({ organizationId: account._id, name: name.trim(), visibility });
      router.replace({ pathname: "/project/[projectId]", params: { projectId } });
    } catch (e) {
      setError(refusalOf(e, "Could not create the project"));
      setSaving(false);
    }
  };

  return (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.page}>
      <TextInput
        accessibilityLabel="Name"
        autoFocus
        value={name}
        onChangeText={setName}
        placeholder="Name"
        placeholderTextColor={theme.inkFaint}
        maxLength={BOARD_LIMITS.PROJECT_NAME_MAX}
        returnKeyType="done"
        onSubmitEditing={() => void save()}
        style={[styles.input, { color: theme.ink, backgroundColor: theme.muted }]}
      />
      <Text style={[styles.label, { color: theme.inkFaint }]}>Who sees it</Text>
      <View style={[styles.segments, { backgroundColor: theme.muted }]}>
        {AUDIENCES.map(({ value, label }) => {
          const on = value === visibility;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => setVisibility(value)}
              style={[styles.segment, on && { backgroundColor: theme.ink }]}>
              <Text style={[styles.segmentLabel, { color: on ? theme.onInk : theme.ink }]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>
          {error}
        </Text>
      ) : null}
      <View style={styles.action}>
        <Button label="Create project" onPress={() => void save()} busy={saving} disabled={!ready} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.page, paddingBottom: 48 },
  input: { fontFamily: font.regular, fontSize: 16, minHeight: 50, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: 13 },
  label: { fontFamily: font.regular, fontSize: 13, marginTop: space.xl, marginBottom: space.sm, paddingHorizontal: space.xs },
  segments: { flexDirection: "row", borderRadius: radius.pill, padding: 3 },
  segment: { flex: 1, minHeight: 44, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
  segmentLabel: { fontFamily: font.medium, fontSize: 15 },
  error: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, marginTop: space.lg },
  action: { marginTop: space.xxl },
});
