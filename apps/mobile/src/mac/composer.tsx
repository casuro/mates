import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { ArrowUpIcon } from "phosphor-react-native/src/icons/ArrowUp";
import { StopIcon } from "phosphor-react-native/src/icons/Stop";
import type { PhoneMate } from "../../../web/src/lib/phone-link/protocol";
import { MateMascot } from "@/components/mate-mascot";
import { font, space, useTheme } from "@/lib/theme";
import { elapsed } from "./chats";
import { faceOf } from "./face";

// The message box of a chat on the Mac: the look of the cloud's
// (components/chat/composer.tsx) with what a Mac can be asked from here,
// which is text, and to stop. What it runs on is chosen at the Mac.

/** The time, each second while something runs. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  return now;
}

export function MacComposer({
  mate,
  text,
  onText,
  working,
  sending,
  disabled,
  onSend,
  onStop,
}: {
  mate: PhoneMate;
  text: string;
  onText(text: string): void;
  /** Whether it works right now, as far as the phone can know. */
  working: boolean;
  /** The Mac has not said yet that it has the message, which stays in the box until then. */
  sending: boolean;
  /** The Mac is not there, or the mate cannot be written to. */
  disabled: boolean;
  onSend(): void;
  onStop(): void;
}) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const now = useNow(working);
  const ready = !disabled && !sending && text.trim().length > 0;
  return (
    <View style={working && [styles.frame, { backgroundColor: theme.muted }]}>
      {working ? (
        <View style={styles.header} accessibilityLiveRegion="polite">
          <MateMascot id={mate.id} name={mate.name} shape={faceOf(mate)} size={20} working />
          <Text numberOfLines={1} style={[styles.headerText, { color: theme.inkSoft }]}>
            {mate.doing || `${mate.name} is working`}
          </Text>
          <Text style={[styles.elapsed, { color: theme.inkFaint }]}>{elapsed(mate.since, now)}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Stop this run"
            hitSlop={10}
            onPress={onStop}
            style={({ pressed }) => [styles.stop, pressed && { backgroundColor: theme.mutedPressed }]}>
            <StopIcon size={11} color={theme.ink} weight="fill" />
            <Text style={[styles.stopLabel, { color: theme.ink }]}>Stop</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={[styles.box, { backgroundColor: theme.background, borderColor: focused ? theme.ringFocus : theme.ring }]}>
        <TextInput
          accessibilityLabel={`Message ${mate.name}`}
          multiline
          value={text}
          onChangeText={onText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={`Message ${mate.name}`}
          placeholderTextColor={theme.inkFaint}
          // Emptied by code it keeps its old height, so the empty box says its own: none, down to its least.
          style={[styles.input, { color: theme.ink }, text === "" && styles.inputEmpty]}
        />
        <View style={styles.bar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send message"
            accessibilityState={{ disabled: !ready, busy: sending }}
            disabled={!ready}
            hitSlop={8}
            onPress={onSend}
            style={[styles.send, { backgroundColor: ready ? theme.ink : theme.muted }]}>
            {sending ? <ActivityIndicator size="small" color={theme.inkFaint} /> : <ArrowUpIcon size={16} color={ready ? theme.onInk : theme.inkFaint} weight="bold" />}
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderRadius: 22, padding: 4 },
  header: { flexDirection: "row", alignItems: "center", gap: space.sm, height: 36, paddingLeft: space.md, paddingRight: 6 },
  headerText: { flexShrink: 1, fontFamily: font.regular, fontSize: 13 },
  elapsed: { fontFamily: font.regular, fontSize: 13, fontVariant: ["tabular-nums"] },
  stop: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 5, height: 26, paddingHorizontal: space.sm, borderRadius: 6 },
  stopLabel: { fontFamily: font.medium, fontSize: 13 },
  box: { borderRadius: 18, borderWidth: 1 },
  input: {
    fontFamily: font.regular,
    fontSize: 16,
    lineHeight: 23,
    minHeight: 52,
    maxHeight: 148,
    paddingHorizontal: space.lg,
    paddingTop: 14,
    paddingBottom: space.xs,
  },
  inputEmpty: { height: 0 },
  bar: { flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: 10, paddingTop: space.xs, paddingBottom: 10 },
  send: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
});
