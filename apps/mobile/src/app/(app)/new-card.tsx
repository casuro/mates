import { useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useMutation } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Button } from "@/components/button";
import { askColumn, FactRow } from "@/components/projects/parts";
import { AssigneeSheet } from "@/components/projects/pick-sheet";
import { WhoFace } from "@/components/projects/who-face";
import { api, type Id } from "@/lib/convex";
import { BOARD_COLUMNS, BOARD_LIMITS, COLUMN_LABEL, type BoardColumn, type Who } from "@/lib/projects";
import { refusalOf } from "@/lib/refusal";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";
import { usePeople, useProjects } from "@/lib/use-projects";

// A new card for a project, in the column the person was looking at. Giving
// it to a mate starts nothing: that is the card's own Start, as on the web.

export default function NewCard() {
  const theme = useTheme();
  const router = useRouter();
  const account = useAccount();
  const params = useLocalSearchParams<{ projectId: string; column?: string }>();
  const projects = useProjects(account._id);
  const project = projects instanceof Error ? undefined : projects?.find((each) => each._id === params.projectId);
  const people = usePeople(account._id, project);
  const create = useMutation(api.mates.board.create);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [column, setColumn] = useState<BoardColumn>(() => BOARD_COLUMNS.find((each) => each === params.column) ?? "todo");
  const [who, setWho] = useState<Who | null>(null);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = title.trim().length > 0;

  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      await create({
        projectId: params.projectId as Id<"mateProjects">,
        title: title.trim(),
        column,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(who ? { assignee: { kind: who.kind, id: who.id } } : {}),
      });
      router.back();
    } catch (e) {
      setError(refusalOf(e, "Could not make the card"));
      setSaving(false);
    }
  };

  const input = [styles.input, { color: theme.ink, backgroundColor: theme.muted }];
  return (
    <>
      <ScrollView
        automaticallyAdjustKeyboardInsets
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={styles.page}>
        <TextInput
          accessibilityLabel="Title"
          autoFocus
          multiline
          submitBehavior="blurAndSubmit"
          returnKeyType="done"
          value={title}
          onChangeText={setTitle}
          placeholder="Title"
          placeholderTextColor={theme.inkFaint}
          maxLength={BOARD_LIMITS.TITLE_MAX}
          style={input}
        />
        <TextInput
          accessibilityLabel="Notes"
          multiline
          scrollEnabled={false}
          value={notes}
          onChangeText={setNotes}
          placeholder="Notes"
          placeholderTextColor={theme.inkFaint}
          maxLength={BOARD_LIMITS.NOTES_MAX}
          style={[input, styles.notes]}
        />
        <View style={[styles.facts, { backgroundColor: theme.muted }]}>
          <FactRow first label="Column" value={COLUMN_LABEL[column]} onPress={() => askColumn("Column", column, setColumn)} />
          <FactRow label="Assigned to" value={who?.name ?? "No one"} face={who ? <WhoFace who={who} size={22} /> : null} onPress={() => setPicking(true)} />
        </View>
        {error ? (
          <Text accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>
            {error}
          </Text>
        ) : null}
        <View style={styles.action}>
          <Button label="Add card" onPress={() => void save()} busy={saving} disabled={!ready} />
        </View>
      </ScrollView>
      <AssigneeSheet open={picking} people={people} value={who ?? undefined} onPick={setWho} onClose={() => setPicking(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.page, paddingBottom: 48, gap: space.md },
  input: { fontFamily: font.regular, fontSize: 16, lineHeight: 23, borderRadius: radius.md, paddingHorizontal: space.lg, paddingTop: 13, paddingBottom: 13 },
  notes: { minHeight: 120, textAlignVertical: "top" },
  facts: { borderRadius: radius.md, overflow: "hidden" },
  error: { fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  action: { marginTop: space.sm },
});
