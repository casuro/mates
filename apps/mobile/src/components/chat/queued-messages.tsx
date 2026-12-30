import { ArrowUpIcon } from "phosphor-react-native/src/icons/ArrowUp";
import { XIcon } from "phosphor-react-native/src/icons/X";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { font, space, useTheme } from "@/lib/theme";
import type { QueuedMessage } from "@/lib/use-message-queue";

// The messages waiting for the mate to finish, first to go on top, between
// its work line and the message box. The arrow puts one into the turn that is
// running.

const ROW = 40;

const words = ({ text, images }: QueuedMessage) => text.replace(/\s+/g, " ") || (images.length === 1 ? "1 photo" : `${images.length} photos`);

export function QueuedMessages({
  items,
  disabled,
  onPush,
  onRemove,
}: {
  items: QueuedMessage[];
  /** A send would be refused (out of credits). */
  disabled: boolean;
  onPush: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const theme = useTheme();
  return (
    // Three and a half rows, so that more are seen to be there.
    <ScrollView alwaysBounceVertical={false} keyboardShouldPersistTaps="handled" style={styles.list}>
      {items.map((item) => (
        <View key={item.id} style={styles.row}>
          <Text numberOfLines={1} accessibilityLabel={`Waiting: ${words(item)}`} style={[styles.words, { color: theme.ink }]}>
            {words(item)}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send now"
            accessibilityState={{ disabled }}
            disabled={disabled}
            hitSlop={{ top: 7, bottom: 7, left: 8, right: 2 }}
            onPress={() => onPush(item.id)}
            style={({ pressed }) => [styles.push, { backgroundColor: pressed ? theme.mutedPressed : theme.background }, disabled && styles.dim]}>
            <ArrowUpIcon size={14} color={theme.ink} weight="bold" />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Remove waiting message"
            hitSlop={{ top: 7, bottom: 7, left: 2, right: 8 }}
            onPress={() => onRemove(item.id)}
            style={({ pressed }) => [styles.remove, pressed && { backgroundColor: theme.mutedPressed }]}>
            <XIcon size={13} color={theme.inkSoft} weight="bold" />
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 0, maxHeight: ROW * 3.5 },
  row: { flexDirection: "row", alignItems: "center", height: ROW, paddingLeft: space.md, paddingRight: 6 },
  words: { flex: 1, fontFamily: font.regular, fontSize: 14, marginRight: space.sm },
  push: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  dim: { opacity: 0.4 },
  remove: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", marginLeft: space.xs },
});
