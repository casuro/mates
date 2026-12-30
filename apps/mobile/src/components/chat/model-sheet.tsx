import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import { ProviderLogo } from "@/components/provider-logo";
import { THINKING_OPTIONS } from "@/lib/mate-chat";
import { font, radius, space, useTheme } from "@/lib/theme";

// The mate's model, picked from the message box as on the web: the models
// this organisation may use, and for a pinned model how long it thinks.
// Auto-mate picks both for itself. A pick is saved at once
// (mates.index.update) and applies from the next message.

export interface ModelOption {
  id: string;
  label: string;
  provider: string;
}

export function ModelSheet({
  open,
  onClose,
  options,
  model,
  auto,
  thinkingLevel,
  error,
  onPickModel,
  onPickThinking,
}: {
  open: boolean;
  onClose(): void;
  options: readonly ModelOption[];
  /** The id of the model in use. */
  model: string;
  /** Whether that model is Auto-mate, which sets its own thinking. */
  auto: boolean;
  thinkingLevel: string;
  /** Why the last pick was refused, if it was. */
  error: string | null;
  onPickModel(id: string): void;
  onPickThinking(id: string): void;
}) {
  const theme = useTheme();
  return (
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: theme.background }]}>
        <View style={styles.head}>
          <Text style={[styles.title, { color: theme.ink }]}>Model</Text>
          <Pressable accessibilityRole="button" hitSlop={10} onPress={onClose} style={styles.done}>
            <Text style={[styles.doneLabel, { color: theme.ink }]}>Done</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          {error ? (
            <Text accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>
              {error}
            </Text>
          ) : null}
          <View style={[styles.group, { backgroundColor: theme.muted }]}>
            {options.map((option, i) => {
              const current = option.id === model;
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: current }}
                  onPress={() => onPickModel(option.id)}
                  style={({ pressed }) => [
                    styles.row,
                    i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
                    pressed && { backgroundColor: theme.mutedPressed },
                  ]}>
                  <ProviderLogo provider={option.provider} size={20} />
                  <Text numberOfLines={1} style={[styles.rowName, { color: theme.ink }]}>
                    {option.label}
                  </Text>
                  {current ? <CheckIcon size={18} color={theme.ink} weight="bold" /> : null}
                </Pressable>
              );
            })}
          </View>

          {auto ? (
            <Text style={[styles.note, { color: theme.inkFaint }]}>
              Auto-mate picks the best model for each message, and how long it thinks.
            </Text>
          ) : (
            <>
              <Text style={[styles.heading, { color: theme.inkFaint }]}>Thinking</Text>
              <View style={[styles.group, { backgroundColor: theme.muted }]}>
                {THINKING_OPTIONS.map((level, i) => {
                  const current = level.id === thinkingLevel;
                  return (
                    <Pressable
                      key={level.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: current }}
                      onPress={() => onPickThinking(level.id)}
                      style={({ pressed }) => [
                        styles.row,
                        i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
                        pressed && { backgroundColor: theme.mutedPressed },
                      ]}>
                      <View style={styles.rowText}>
                        <Text style={[styles.levelName, { color: theme.ink }]}>{level.label}</Text>
                        <Text style={[styles.rowHint, { color: theme.inkFaint }]}>{level.hint}</Text>
                      </View>
                      {current ? <CheckIcon size={18} color={theme.ink} weight="bold" /> : null}
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  head: { height: 56, alignItems: "center", justifyContent: "center" },
  title: { fontFamily: font.medium, fontSize: 17 },
  done: { position: "absolute", right: space.lg, height: 44, justifyContent: "center" },
  doneLabel: { fontFamily: font.medium, fontSize: 16 },
  body: { padding: space.page, paddingBottom: 48 },
  error: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, marginBottom: space.md },
  heading: { fontFamily: font.regular, fontSize: 13, marginTop: space.xxl, marginBottom: space.xs },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 19, marginTop: space.md, paddingHorizontal: space.xs },
  group: { borderRadius: radius.md, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 52, paddingHorizontal: space.lg, paddingVertical: space.sm },
  rowText: { flex: 1, gap: 2 },
  rowName: { flex: 1, fontFamily: font.medium, fontSize: 16 },
  levelName: { fontFamily: font.medium, fontSize: 16 },
  rowHint: { fontFamily: font.regular, fontSize: 13 },
});
