import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { useMutation, useQueries } from "convex/react";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { PauseIcon } from "phosphor-react-native/src/icons/Pause";
import { PlayIcon } from "phosphor-react-native/src/icons/Play";
import { XIcon } from "phosphor-react-native/src/icons/X";
import { api, type Doc, type Id } from "@/lib/convex";
import { refusalOf } from "@/lib/refusal";
import { routineLine } from "@/lib/routine-words";
import { font, radius, space, useTheme } from "@/lib/theme";

// What a mate does on a schedule, in its card: a row that says how many
// routines there are, and the list it opens in the same sheet. As on the
// web (components/mates/mate-routines.tsx), a routine is made by asking the
// mate in chat; here it is paused, resumed or deleted.

const OFFLINE = "Check your connection and try again.";

/** Undefined while loading; an Error, not a crash, when the server refuses. */
type Routines = Doc<"mateRoutines">[] | Error | undefined;

/** Asked only while the card is up. */
export function useMateRoutines(mateId: Id<"mates">, open: boolean): Routines {
  const queries = useMemo(
    () => (open ? { routines: { query: api.mates.routines.list, args: { mateId } } } : {}),
    [mateId, open],
  );
  return (useQueries(queries as Parameters<typeof useQueries>[0]) as { routines?: Routines }).routines;
}

/** Loading, failed or none: what stands where the routines would. */
function Instead({ routines, mateName }: { routines: Routines; mateName: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.group, styles.instead, { backgroundColor: theme.muted }]}>
      {routines === undefined ? (
        <ActivityIndicator accessibilityLabel="Loading routines" color={theme.inkFaint} />
      ) : (
        <Text style={[styles.words, { color: theme.inkSoft }]}>
          {routines instanceof Error
            ? "Could not load the routines."
            : `Ask ${mateName} to do something every morning, or every few hours, and it shows up here.`}
        </Text>
      )}
    </View>
  );
}

/** The card's own part: the way into the list, or what to ask for when there is none. */
export function RoutinesEntry({ routines, mateName, onOpen }: { routines: Routines; mateName: string; onOpen(): void }) {
  const theme = useTheme();
  if (!Array.isArray(routines) || routines.length === 0) {
    return (
      <>
        <Text style={[styles.heading, { color: theme.inkFaint }]}>Routines</Text>
        <Instead routines={routines} mateName={mateName} />
      </>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Routines, ${routines.length}`}
      onPress={onOpen}
      style={({ pressed }) => [styles.group, styles.entry, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
      <Text style={[styles.entryName, { color: theme.ink }]}>Routines</Text>
      <Text style={[styles.count, { color: theme.inkSoft }]}>{routines.length}</Text>
      <CaretRightIcon size={16} color={theme.inkFaint} weight="bold" />
    </Pressable>
  );
}

export function RoutineList({ routines, mateName }: { routines: Routines; mateName: string }) {
  const theme = useTheme();
  // "in 12 min" keeps counting while the list is up.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);

  if (!Array.isArray(routines) || routines.length === 0) return <Instead routines={routines} mateName={mateName} />;
  return (
    <View style={[styles.group, { backgroundColor: theme.muted }]}>
      {routines.map((routine, i) => (
        <RoutineRow key={routine._id} routine={routine} mateName={mateName} now={now} first={i === 0} />
      ))}
    </View>
  );
}

function RoutineRow({ routine, mateName, now, first }: { routine: Doc<"mateRoutines">; mateName: string; now: Date; first: boolean }) {
  const theme = useTheme();
  const setStatus = useMutation(api.mates.routines.setStatus);
  const remove = useMutation(api.mates.routines.remove);
  const [busy, setBusy] = useState<"status" | "delete" | null>(null);
  // Two lines of what it does, all of it on a tap.
  const [whole, setWhole] = useState(false);
  const paused = routine.status === "paused";
  const Icon = paused ? PlayIcon : PauseIcon;

  const toggle = () => {
    setBusy("status");
    setStatus({ routineId: routine._id, status: paused ? "active" : "paused" })
      .catch((error: unknown) => Alert.alert(paused ? "Not resumed" : "Not paused", refusalOf(error, OFFLINE)))
      .finally(() => setBusy(null));
  };

  const askToDelete = () => {
    Alert.alert(`Delete ${routine.title}?`, `${mateName} stops doing it. This cannot be undone.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          setBusy("delete");
          // Deleted, the row goes with the list's next answer.
          remove({ routineId: routine._id }).catch((error: unknown) => {
            setBusy(null);
            Alert.alert("Not deleted", refusalOf(error, OFFLINE));
          });
        },
      },
    ]);
  };

  return (
    <View style={[styles.row, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${paused ? "Resume" : "Pause"} ${routine.title}`}
        accessibilityState={{ disabled: busy !== null, busy: busy === "status" }}
        disabled={busy !== null}
        onPress={toggle}
        style={({ pressed }) => [styles.press, pressed && styles.pressed]}>
        {busy === "status" ? (
          <ActivityIndicator color={theme.inkFaint} />
        ) : (
          <View style={[styles.ring, { borderColor: paused ? theme.inkFaint : theme.positive }]}>
            <Icon size={14} weight="fill" color={paused ? theme.inkSoft : theme.positive} />
          </View>
        )}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: whole }}
        onPress={() => setWhole((was) => !was)}
        style={styles.text}>
        <Text numberOfLines={whole ? undefined : 2} style={[styles.title, { color: theme.ink }]}>
          {routine.title}
        </Text>
        <Text style={[styles.when, { color: theme.inkSoft }]}>{routineLine(routine, now)}</Text>
        <Text numberOfLines={whole ? undefined : 2} style={[styles.prompt, { color: theme.inkSoft }]}>
          {routine.prompt}
        </Text>
        {routine.lastError ? (
          <Text numberOfLines={whole ? undefined : 3} style={[styles.when, { color: theme.danger }]}>
            Last run did not go out: {routine.lastError}
          </Text>
        ) : null}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Delete ${routine.title}`}
        accessibilityState={{ disabled: busy !== null, busy: busy === "delete" }}
        disabled={busy !== null}
        onPress={askToDelete}
        style={({ pressed }) => [styles.press, pressed && styles.pressed]}>
        {busy === "delete" ? <ActivityIndicator color={theme.inkFaint} /> : <XIcon size={16} color={theme.inkSoft} weight="bold" />}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { fontFamily: font.regular, fontSize: 13, marginTop: 28, marginBottom: space.sm, paddingHorizontal: space.xs },
  group: { borderRadius: radius.md, overflow: "hidden" },
  instead: { minHeight: 56, justifyContent: "center", paddingHorizontal: space.lg, paddingVertical: space.md },
  words: { fontFamily: font.regular, fontSize: 15, lineHeight: 21 },
  entry: { flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: 28, minHeight: 56, paddingHorizontal: space.lg, paddingVertical: space.sm },
  entryName: { flex: 1, fontFamily: font.medium, fontSize: 16 },
  count: { fontFamily: font.regular, fontSize: 15 },
  row: { flexDirection: "row", alignItems: "flex-start", paddingHorizontal: space.xs, paddingVertical: space.sm },
  press: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.5 },
  ring: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, minHeight: 44, gap: 2, paddingHorizontal: space.xs, paddingVertical: 10 },
  title: { fontFamily: font.medium, fontSize: 16, lineHeight: 22 },
  when: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  prompt: { fontFamily: font.regular, fontSize: 15, lineHeight: 21, marginTop: space.xs },
});
