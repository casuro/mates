import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import type { PhoneMate, PhoneNeed } from "../../../web/src/lib/phone-link/protocol";
import { Button } from "@/components/button";
import { MateMascot } from "@/components/mate-mascot";
import { font, radius, space, useTheme } from "@/lib/theme";
import { listWhen } from "@/lib/when";
import { faceOf } from "./face";
import { useMac, useMacPart } from "./provider";

// One thing a mate waits for, answered in place, as the Mac's own card has it
// (apps/desktop/src/NeedsCard.tsx): what it wants to do, everything that
// would be sent, and the mate's own reason as the mate's.

/** A card that just appeared, or took another's place, takes no press: it was meant for what was there before. */
const PAUSE_MS = 600;
/** Text longer than this is folded, and says so. */
const FOLD_LINES = 9;
const isLong = (text: string) => text.length > 360 || text.split("\n").length > FOLD_LINES;

function Whole({ text }: { text: string }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  if (!text) return <Text style={[styles.value, { color: theme.inkFaint }]}>Empty</Text>;
  return (
    <>
      <Text selectable numberOfLines={isLong(text) && !open ? FOLD_LINES : undefined} style={[styles.value, { color: theme.ink }]}>
        {text}
      </Text>
      {isLong(text) ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={8} onPress={() => setOpen(!open)}>
          <Text style={[styles.more, { color: theme.ink }]}>{open ? "Show less" : "Show all"}</Text>
        </Pressable>
      ) : null}
    </>
  );
}

export function NeedCard({ need, mate, onMate }: { need: PhoneNeed; mate: PhoneMate; /** On the list: opens the mate's chat, and says whose it is. */ onMate?(): void }) {
  const theme = useTheme();
  const mac = useMac();
  const { height } = useWindowDimensions();
  const ready = useMacPart((now) => now.here);
  const [always, setAlways] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settled = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      settled.current = true;
    }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, []);

  const answer = async (reply: "yes" | "always" | "no", words?: string) => {
    if (busy || !settled.current) return;
    setBusy(true);
    setError(null);
    try {
      await mac.answer(need.id, words === undefined ? { answer: reply } : { answer: reply, text: words });
      // The card goes with the news that it was answered.
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Your answer did not arrive. Try again.");
      setBusy(false);
    }
  };
  const off = !ready || busy;
  const said = text.trim();

  return (
    <View accessibilityLabel={`${mate.name}: ${need.title}`} style={[styles.card, { backgroundColor: theme.muted }]}>
      {onMate ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Open the chat with ${mate.name}`} hitSlop={6} onPress={onMate} style={styles.who}>
          <MateMascot id={mate.id} name={mate.name} shape={faceOf(mate)} size={24} />
          <Text numberOfLines={1} style={[styles.whoName, { color: theme.inkSoft }]}>
            {mate.name}
          </Text>
          <Text style={[styles.small, { color: theme.inkFaint }]}>{listWhen(need.at)}</Text>
        </Pressable>
      ) : null}
      {/* Only this scrolls, so that the buttons are never pushed off the screen. */}
      <ScrollView alwaysBounceVertical={false} keyboardShouldPersistTaps="handled" style={{ maxHeight: height * 0.36 }} contentContainerStyle={styles.what}>
        <View>
          <Text selectable style={[styles.title, { color: theme.ink }]}>
            {need.title}
          </Text>
          {need.site ? <Text style={[styles.small, { color: theme.inkSoft }]}>{need.site}</Text> : null}
        </View>
        {need.fields?.map((field, i) => (
          <View key={i}>
            <Text style={[styles.small, { color: theme.inkSoft }]}>{field.label}</Text>
            <Whole text={field.value} />
          </View>
        ))}
        {need.why ? (
          <Text selectable style={[styles.small, { color: theme.inkSoft }]}>
            {mate.name} says: {need.why}
          </Text>
        ) : null}
      </ScrollView>

      {error ? (
        <Text accessibilityRole="alert" style={[styles.small, { color: theme.danger }]}>
          {error}
        </Text>
      ) : null}

      {need.kind === "takeover" ? (
        <Text style={[styles.value, { color: theme.inkSoft }]}>You can only do this at your Mac.</Text>
      ) : need.kind === "question" ? (
        <View style={styles.answers}>
          {need.choices?.length ? (
            need.choices.map((choice, i) => (
              <Pressable
                key={i}
                accessibilityRole="button"
                accessibilityState={{ disabled: off }}
                disabled={off}
                onPress={() => void answer("yes", choice)}
                style={({ pressed }) => [styles.choice, { backgroundColor: pressed ? theme.mutedPressed : theme.background }, off && styles.dim]}>
                <Text style={[styles.value, { color: theme.ink }]}>{choice}</Text>
              </Pressable>
            ))
          ) : (
            <TextInput
              accessibilityLabel="Your answer"
              multiline
              value={text}
              onChangeText={setText}
              placeholder="Your answer"
              placeholderTextColor={theme.inkFaint}
              style={[styles.input, { color: theme.ink, backgroundColor: theme.background, borderColor: theme.ring }]}
            />
          )}
          <View style={styles.buttons}>
            <View style={styles.button}>
              <Button kind="quiet" label="Skip" disabled={off} onPress={() => void answer("no")} />
            </View>
            {need.choices?.length ? null : (
              <View style={styles.button}>
                <Button label="Answer" disabled={off || !said} onPress={() => void answer("yes", said)} />
              </View>
            )}
          </View>
        </View>
      ) : (
        <View style={styles.answers}>
          {need.always ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: always }}
              hitSlop={6}
              onPress={() => setAlways(!always)}
              style={styles.always}>
              <View style={[styles.box, { borderColor: always ? theme.ink : theme.inkFaint, backgroundColor: always ? theme.ink : "transparent" }]}>
                {always ? <CheckIcon size={13} color={theme.onInk} weight="bold" /> : null}
              </View>
              <Text style={[styles.alwaysText, { color: theme.inkSoft }]}>{need.always}</Text>
            </Pressable>
          ) : null}
          <View style={styles.buttons}>
            <View style={styles.button}>
              <Button kind="quiet" label="No" disabled={off} onPress={() => void answer("no")} />
            </View>
            <View style={styles.button}>
              <Button
                label={always && need.always ? "Always allow" : "Yes, go ahead"}
                disabled={off}
                onPress={() => void answer(always && need.always ? "always" : "yes")}
              />
            </View>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card - 4, padding: space.lg, gap: space.md },
  who: { flexDirection: "row", alignItems: "center", gap: space.sm },
  whoName: { flex: 1, fontFamily: font.medium, fontSize: 14 },
  what: { gap: space.md },
  title: { fontFamily: font.medium, fontSize: 16, lineHeight: 22 },
  value: { fontFamily: font.regular, fontSize: 15, lineHeight: 21 },
  small: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  more: { fontFamily: font.medium, fontSize: 13, lineHeight: 20, textDecorationLine: "underline" },
  answers: { gap: space.sm },
  choice: { minHeight: 44, justifyContent: "center", borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: 10 },
  dim: { opacity: 0.5 },
  input: {
    fontFamily: font.regular,
    fontSize: 16,
    lineHeight: 22,
    minHeight: 48,
    maxHeight: 140,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingTop: 12,
    paddingBottom: 12,
  },
  buttons: { flexDirection: "row", gap: space.sm },
  button: { flex: 1 },
  always: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 32 },
  box: { width: 20, height: 20, borderRadius: 6, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  alwaysText: { flex: 1, fontFamily: font.regular, fontSize: 14, lineHeight: 19 },
});
