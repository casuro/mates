import { useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useMutation } from "convex/react";
import { useRouter } from "expo-router";
import { Button } from "@/components/button";
import { MateMascot } from "@/components/mate-mascot";
import { api } from "@/lib/convex";
import { MATE_CHARACTERS } from "@/lib/mate-look";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";

// A new mate, as the web's Create a mate dialog makes one (mate-dialog.tsx):
// an animal, a name, and what it is for. It starts on Auto-mate, thinking at
// the web's default, and opens straight into its chat.

/** The router's id and the default thinking level (convex/lib/ai/routing.ts, mate-dialog.tsx). */
const CASURO_AUTO = "casuro/auto";
const DEFAULT_THINKING = "low";

/** What the brief's placeholder suggests: the Executive Assistant's (convex/mates/defaults.ts). */
const EXAMPLE_BRIEF =
  "You are my executive assistant. Every morning, brief me on my calendar and anything urgent in my inbox. Book meetings when I ask and keep them short.";

export default function NewMate() {
  const theme = useTheme();
  const router = useRouter();
  const account = useAccount();
  const create = useMutation(api.mates.index.create);

  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  // An animal at random to start from, so no two people's mates all look
  // alike. Its colour, which only tints its name, is the server's to pick.
  const [shape, setShape] = useState<string>(() => MATE_CHARACTERS[Math.floor(Math.random() * MATE_CHARACTERS.length)].id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = name.trim().length > 0 && instructions.trim().length > 0;

  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      const mateId = await create({
        organizationId: account._id,
        name: name.trim(),
        instructions: instructions.trim(),
        model: CASURO_AUTO,
        thinkingLevel: DEFAULT_THINKING,
        shape,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      // The new mate's chat takes this page's place: back goes home.
      router.replace({ pathname: "/mate/[mateId]", params: { mateId } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message.replace(/^.*Error: /, "") : "Could not create the mate");
      setSaving(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.screen, { backgroundColor: theme.background }]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.page}>
        <View style={styles.face}>
          <MateMascot id="" name={name || "Mate"} shape={shape} size={104} />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {MATE_CHARACTERS.map((option) => (
            <Chip key={option.id} label={option.label} selected={option.id === shape} onPress={() => setShape(option.id)} />
          ))}
        </ScrollView>

        <Text style={[styles.label, { color: theme.inkFaint }]}>Name</Text>
        <TextInput
          accessibilityLabel="Name"
          value={name}
          onChangeText={setName}
          placeholder="Name, e.g. Melon"
          placeholderTextColor={theme.inkFaint}
          returnKeyType="next"
          maxLength={60}
          style={[styles.input, { color: theme.ink, backgroundColor: theme.muted }]}
        />

        <Text style={[styles.label, { color: theme.inkFaint }]}>What it does</Text>
        <TextInput
          accessibilityLabel="What it does"
          multiline
          value={instructions}
          onChangeText={setInstructions}
          placeholder={EXAMPLE_BRIEF}
          placeholderTextColor={theme.inkFaint}
          style={[styles.input, styles.brief, { color: theme.ink, backgroundColor: theme.muted }]}
        />
        <Text style={[styles.note, { color: theme.inkFaint }]}>
          It gets its own computer with a browser. It starts on Auto-mate; change the model from its chat.
        </Text>

        {error ? (
          <Text accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>
            {error}
          </Text>
        ) : null}
        <View style={styles.action}>
          <Button label="Create mate" onPress={() => void save()} busy={saving} disabled={!ready} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress(): void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.chip, { backgroundColor: selected ? theme.ink : theme.muted }]}>
      <Text style={[styles.chipLabel, { color: selected ? theme.onInk : theme.ink }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { padding: space.page, paddingBottom: 48 },
  face: { alignItems: "center", paddingVertical: space.lg },
  chips: { flexDirection: "row", gap: space.sm, marginBottom: space.sm, paddingRight: space.page },
  chip: { height: 34, paddingHorizontal: 14, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
  chipLabel: { fontFamily: font.medium, fontSize: 14 },
  label: { fontFamily: font.regular, fontSize: 13, marginTop: space.xl, marginBottom: space.sm, paddingHorizontal: space.xs },
  input: { fontFamily: font.regular, fontSize: 16, lineHeight: 23, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: 13 },
  brief: { minHeight: 132, textAlignVertical: "top" },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 19, marginTop: space.sm, paddingHorizontal: space.xs },
  error: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, marginTop: space.lg },
  action: { marginTop: space.xxl },
});
