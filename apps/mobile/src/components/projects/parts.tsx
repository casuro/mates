import type { ReactNode } from "react";
import { ActionSheetIOS, ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { PlusIcon } from "phosphor-react-native/src/icons/Plus";
import { BOARD_COLUMNS, COLUMN_LABEL, type BoardColumn } from "@/lib/projects";
import { font, space, useTheme } from "@/lib/theme";

/** What stands in for a screen's content: loading, or one line and what to do about it. */
export function Middle({ words, children }: { words?: string; children?: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={[styles.middle, { backgroundColor: theme.background }]}>
      {words ? <Text style={[styles.words, { color: theme.ink }]}>{words}</Text> : <ActivityIndicator color={theme.inkFaint} />}
      {children}
    </View>
  );
}

export function PlusButton({ label, onPress }: { label: string; onPress(): void }) {
  const theme = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={onPress} style={styles.plus}>
      <PlusIcon size={20} color={theme.ink} />
    </Pressable>
  );
}

/** One fact of a card, which opens what changes it when `onPress` is given. */
export function FactRow({ label, value, face, first, onPress }: { label: string; value: string; face?: ReactNode; first?: boolean; onPress?(): void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessible
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityLabel={`${label}: ${value}`}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [
        styles.fact,
        !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
        pressed && { backgroundColor: theme.mutedPressed },
      ]}>
      <Text style={[styles.factLabel, { color: theme.inkSoft }]}>{label}</Text>
      <View style={styles.factValue}>
        {face}
        <Text numberOfLines={2} style={[styles.factText, { color: theme.ink }]}>
          {value}
        </Text>
        {onPress ? <CaretRightIcon size={14} color={theme.inkFaint} /> : null}
      </View>
    </Pressable>
  );
}

/** Asks which column a card goes to, the one it is in left out. */
export function askColumn(title: string, now: BoardColumn, onPick: (column: BoardColumn) => void): void {
  const others = BOARD_COLUMNS.filter((column) => column !== now);
  ActionSheetIOS.showActionSheetWithOptions(
    { title, options: [...others.map((column) => COLUMN_LABEL[column]), "Cancel"], cancelButtonIndex: others.length },
    (index) => {
      if (others[index]) onPick(others[index]);
    },
  );
}

const styles = StyleSheet.create({
  middle: { flex: 1, alignItems: "center", justifyContent: "center", gap: space.lg, padding: space.xxl },
  words: { fontFamily: font.medium, fontSize: 17, lineHeight: 23, textAlign: "center" },
  plus: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  fact: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 50, paddingHorizontal: space.lg, paddingVertical: space.sm },
  factLabel: { fontFamily: font.regular, fontSize: 15, lineHeight: 20 },
  factValue: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: space.sm },
  factText: { flexShrink: 1, fontFamily: font.medium, fontSize: 15, lineHeight: 20, textAlign: "right" },
});
