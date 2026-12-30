import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CaretLeftIcon } from "phosphor-react-native/src/icons/CaretLeft";
import { font, space, useTheme } from "@/lib/theme";

// The page sheet both of the Models page's sheets sit in, headed as the
// message box's model sheet is (components/chat/model-sheet.tsx).

export function Sheet({
  open,
  title,
  onClose,
  onBack,
  children,
}: {
  open: boolean;
  title: string;
  onClose(): void;
  /** The way back to the sheet's first list, while a second one is up. */
  onBack?(): void;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: theme.background }]}>
        <View style={styles.head}>
          {onBack ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={10} onPress={onBack} style={styles.back}>
              <CaretLeftIcon size={20} color={theme.ink} weight="bold" />
            </Pressable>
          ) : null}
          <Text numberOfLines={1} style={[styles.title, { color: theme.ink }]}>
            {title}
          </Text>
          <Pressable accessibilityRole="button" hitSlop={10} onPress={onClose} style={styles.done}>
            <Text style={[styles.doneLabel, { color: theme.ink }]}>Done</Text>
          </Pressable>
        </View>
        {/* Each list starts at its own top. */}
        <ScrollView key={title} contentContainerStyle={styles.body}>
          {children}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  head: { height: 56, alignItems: "center", justifyContent: "center", paddingHorizontal: 72 },
  title: { fontFamily: font.medium, fontSize: 17 },
  back: { position: "absolute", left: space.lg, height: 44, justifyContent: "center" },
  done: { position: "absolute", right: space.lg, height: 44, justifyContent: "center" },
  doneLabel: { fontFamily: font.medium, fontSize: 16 },
  body: { padding: space.page, paddingBottom: 48 },
});
