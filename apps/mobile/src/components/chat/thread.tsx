import { useEffect, useState } from "react";
import { ActivityIndicator, FlatList, StyleSheet, View } from "react-native";
import { ThreadRowView } from "./thread-row";
import { space, useTheme } from "@/lib/theme";
import type { ThreadRow } from "@/lib/thread-rows";
import { useEndPinned } from "@/lib/use-end-pinned";

// A mate's thread, opening at its newest message and staying there
// (lib/use-end-pinned): it holds its place as older pages arrive above,
// follows the reply while the owner is at the bottom, and goes to the
// owner's own message when they send one.
export function Thread({
  rows,
  sends,
  hasOlder,
  loadingOlder,
  loadOlder,
  onReport,
}: {
  rows: ThreadRow[];
  /** How many messages the owner has sent from this screen: a change scrolls to the end. */
  sends: number;
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder(): void;
  /** Report one of the mate's replies as objectionable. */
  onReport(text: string): void;
}) {
  const theme = useTheme();
  const { list, placed, onContentSizeChange, onLayout, onScroll, followNext } = useEndPinned<ThreadRow>();
  // The first page is measured whole, so the end it is placed at is the real one.
  const [firstRows] = useState(rows.length);

  useEffect(() => {
    if (sends > 0) followNext();
  }, [sends, followNext]);

  return (
    <FlatList
      ref={list}
      data={rows}
      keyExtractor={(row) => row.id}
      renderItem={({ item, index }) => (
        <ThreadRowView
          row={item}
          onReport={onReport}
          // A key typed into an app's card: the card is brought above the keyboard.
          onTyping={
            item.kind === "app"
              ? () => list.current?.scrollToIndex({ index, viewPosition: 1, viewOffset: -space.md, animated: true })
              : undefined
          }
        />
      )}
      style={placed ? undefined : styles.unplaced}
      contentContainerStyle={styles.thread}
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      initialNumToRender={firstRows}
      onContentSizeChange={onContentSizeChange}
      onLayout={onLayout}
      onScroll={onScroll}
      scrollEventThrottle={64}
      // Rows added above leave what is on screen where it is.
      maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
      onStartReached={() => {
        if (placed && hasOlder) loadOlder();
      }}
      onStartReachedThreshold={0.4}
      ListHeaderComponent={
        loadingOlder ? (
          <View style={styles.older}>
            <ActivityIndicator color={theme.inkFaint} />
          </View>
        ) : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  thread: { paddingHorizontal: space.page, paddingVertical: space.md, gap: space.lg },
  older: { paddingVertical: space.lg },
  unplaced: { opacity: 0 },
});
