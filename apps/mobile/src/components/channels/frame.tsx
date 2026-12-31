import type { ReactNode } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CaretLeftIcon } from "phosphor-react-native/src/icons/CaretLeft";
import { font, space, useTheme } from "@/lib/theme";

// The page sheet a channel's sheets sit in, headed as the Models page's are
// (components/models/sheet.tsx). What is inside scrolls by itself, and the
// word on the right can be an action that is busy or not ready.
export function Frame({
  open,
  title,
  onClose,
  onBack,
  action = "Done",
  onAction,
  ready = true,
  busy = false,
  children,
}: {
  open: boolean;
  title: string;
  onClose(): void;
  /** The way back to the sheet's first page. */
  onBack?(): void;
  action?: string;
  /** Closes the sheet when left out. */
  onAction?(): void;
  ready?: boolean;
  busy?: boolean;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: theme.background }]}>
        <View style={styles.head}>
          {onBack ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Back" disabled={busy} hitSlop={10} onPress={onBack} style={styles.back}>
              <CaretLeftIcon size={20} color={theme.ink} weight="bold" />
            </Pressable>
          ) : null}
          <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: theme.ink }]}>
            {title}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action}
            accessibilityState={{ disabled: !ready || busy, busy }}
            disabled={!ready || busy}
            hitSlop={10}
            onPress={onAction ?? onClose}
            style={styles.action}>
            {busy ? (
              <ActivityIndicator color={theme.inkFaint} />
            ) : (
              <Text maxFontSizeMultiplier={1.4} style={[styles.actionLabel, { color: ready ? theme.ink : theme.inkFaint }]}>
                {action}
              </Text>
            )}
          </Pressable>
        </View>
        {children}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  head: { minHeight: 56, alignItems: "center", justifyContent: "center", paddingHorizontal: 84 },
  title: { fontFamily: font.medium, fontSize: 17 },
  back: { position: "absolute", left: space.lg, minWidth: 44, height: 44, justifyContent: "center" },
  action: { position: "absolute", right: space.lg, minWidth: 44, height: 44, alignItems: "flex-end", justifyContent: "center" },
  actionLabel: { fontFamily: font.medium, fontSize: 16 },
});
