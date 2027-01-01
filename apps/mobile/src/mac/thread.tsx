import { memo, useEffect, useState } from "react";
import { ActionSheetIOS, ActivityIndicator, FlatList, Linking, Pressable, Share, StyleSheet, Text, View } from "react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CalendarCheckIcon } from "phosphor-react-native/src/icons/CalendarCheck";
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { CursorClickIcon } from "phosphor-react-native/src/icons/CursorClick";
import { PaperPlaneTiltIcon } from "phosphor-react-native/src/icons/PaperPlaneTilt";
import { WarningIcon } from "phosphor-react-native/src/icons/Warning";
import { readPhotos, type PhoneItem } from "../../../web/src/lib/phone-link/protocol";
import { Markdown } from "@/components/chat/markdown";
import { SUPPORT_EMAIL } from "@/lib/links";
import { font, space, useTheme } from "@/lib/theme";
import { useEndPinned } from "@/lib/use-end-pinned";
import { threadWhen } from "@/lib/when";
import type { Row } from "./chats";
import { SentPhoto } from "./sent-photo";

// A chat on the Mac, drawn as the cloud's are (components/chat/thread.tsx
// and thread-row.tsx, whose rows come from another kind of conversation and
// reach for the account): it opens at its newest message and stays there.

/** Nobody of ours sees what is said on a Mac: a report is a mail the person sees whole and sends themselves. */
function report(text: string) {
  const body = `What is wrong with this reply?\n\n\n---\n${text.slice(0, 1_500)}`;
  void Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Report a reply")}&body=${encodeURIComponent(body)}`).catch(() => undefined);
}

function Steps({ steps }: { steps: PhoneItem[] }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const last = steps[steps.length - 1];
  const more = steps.length > 1;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open, disabled: !more }}
        accessibilityLabel={more ? `${last.text}, ${steps.length} steps` : last.text}
        disabled={!more}
        hitSlop={8}
        onPress={() => setOpen((was) => !was)}
        style={styles.head}>
        <CursorClickIcon size={15} color={theme.inkFaint} />
        <Text numberOfLines={1} style={[styles.quiet, styles.fill, { color: theme.inkSoft }]}>
          {last.text}
        </Text>
        {more ? (
          <>
            <Text style={[styles.count, { color: theme.inkFaint }]}>{steps.length} steps</Text>
            <CaretRightIcon size={12} color={theme.inkFaint} weight="bold" style={open ? styles.caretOpen : undefined} />
          </>
        ) : null}
      </Pressable>
      {open && more ? (
        <View style={[styles.steps, { borderLeftColor: theme.hairline }]}>
          {steps.map((step) => (
            <Text key={step.id} style={[styles.quiet, { color: theme.inkSoft }]}>
              {step.text}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Item({ item, mateId, mateName }: { item: PhoneItem; mateId: string; mateName: string }) {
  const theme = useTheme();
  const { words, names } = readPhotos(item.kind === "user" ? item.text : "");
  switch (item.kind) {
    case "user":
      // Nobody wrote a routine's message: its name says what started the turn.
      if (item.routine) {
        return (
          <View style={styles.head}>
            <CalendarCheckIcon size={15} color={theme.inkFaint} />
            <Text numberOfLines={1} style={[styles.quiet, styles.fill, { color: theme.ink }]}>
              {item.routine}
            </Text>
          </View>
        );
      }
      return (
        <View style={styles.userSide}>
          {item.reply ? (
            <Text numberOfLines={2} style={[styles.reply, { color: theme.inkFaint }]}>
              {item.reply.kind === "user" ? "You" : mateName}: {readPhotos(item.reply.text).words.replace(/\s+/g, " ") || "Photo"}
            </Text>
          ) : null}
          {names.length ? (
            <View style={styles.photos}>
              {names.map((name) => (
                <SentPhoto key={name} mateId={mateId} name={name} />
              ))}
            </View>
          ) : null}
          {words ? <View style={[styles.bubble, { backgroundColor: theme.muted }]}>
            <Text selectable style={[styles.userText, { color: item.queued ? theme.inkFaint : theme.ink }]}>
              {words}
            </Text>
          </View> : null}
          {item.queued ? <Text style={[styles.count, { color: theme.inkFaint }]}>Waits until {mateName} is done</Text> : null}
        </View>
      );
    case "mate":
      return (
        <Pressable
          accessibilityHint="Hold to copy, share or report"
          delayLongPress={350}
          onLongPress={() =>
            ActionSheetIOS.showActionSheetWithOptions(
              { options: ["Copy or share", "Report this reply", "Cancel"], destructiveButtonIndex: 1, cancelButtonIndex: 2 },
              (index) => {
                if (index === 0) void Share.share({ message: item.text });
                if (index === 1) report(item.text);
              },
            )
          }>
          <Markdown text={item.text} />
        </Pressable>
      );
    case "error":
      return (
        <View accessibilityRole="alert" style={styles.error}>
          <WarningIcon size={15} color={theme.danger} weight="fill" style={styles.errorIcon} />
          <Text selectable style={[styles.quiet, styles.fill, { color: theme.danger }]}>
            {item.text}
          </Text>
        </View>
      );
    case "job":
      return (
        <View style={styles.head}>
          <PaperPlaneTiltIcon size={15} color={theme.inkFaint} />
          <Text numberOfLines={2} style={[styles.quiet, styles.fill, { color: theme.inkSoft }]}>
            {item.text}
          </Text>
        </View>
      );
    default:
      return (
        <Text selectable style={[styles.quiet, { color: theme.inkFaint }]}>
          {item.text}
        </Text>
      );
  }
}

const same = (a: Row, b: Row): boolean =>
  a.kind === "item" && b.kind === "item"
    ? a.item === b.item
    : a.kind === "steps" && b.kind === "steps"
      ? a.steps.length === b.steps.length && a.steps.every((step, i) => step === b.steps[i])
      : a.kind === "time" && b.kind === "time" && a.at === b.at;

/** A long chat is not drawn again for every word that comes in at its end. */
const RowView = memo(
  function RowView({ row, mateId, mateName }: { row: Row; mateId: string; mateName: string }) {
    const theme = useTheme();
    if (row.kind === "time") return <Text style={[styles.time, { color: theme.inkFaint }]}>{threadWhen(row.at)}</Text>;
    if (row.kind === "steps") return <Steps steps={row.steps} />;
    return <Item item={row.item} mateId={mateId} mateName={mateName} />;
  },
  (a, b) => a.mateName === b.mateName && same(a.row, b.row),
);

export function MacThread({
  rows,
  mateId,
  mateName,
  sends,
  hasOlder,
  loadingOlder,
  loadOlder,
}: {
  rows: Row[];
  mateId: string;
  mateName: string;
  /** How many messages were sent from this screen: a change scrolls to the end. */
  sends: number;
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder(): void;
}) {
  const theme = useTheme();
  const { list, placed, onContentSizeChange, onLayout, onScroll, followNext } = useEndPinned<Row>();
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
      renderItem={({ item }) => <RowView row={item} mateId={mateId} mateName={mateName} />}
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
        if (placed && hasOlder && !loadingOlder) loadOlder();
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
  time: { fontFamily: font.regular, fontSize: 13, textAlign: "center", paddingTop: space.sm },
  userSide: { alignItems: "flex-end", gap: space.xs },
  reply: { maxWidth: "84%", fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  photos: { maxWidth: "84%", flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: space.xs },
  bubble: { maxWidth: "84%", borderRadius: 12, paddingHorizontal: space.lg, paddingVertical: 10 },
  userText: { fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  head: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 28 },
  fill: { flex: 1 },
  quiet: { fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  count: { fontFamily: font.regular, fontSize: 13, fontVariant: ["tabular-nums"] },
  caretOpen: { transform: [{ rotate: "90deg" }] },
  steps: { marginTop: space.xs, marginLeft: 7, paddingLeft: space.md, borderLeftWidth: 1, gap: space.xs },
  error: { flexDirection: "row", gap: space.sm },
  errorIcon: { marginTop: 2 },
});
