import { useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useMutation, useQuery } from "convex/react";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Button } from "@/components/button";
import { CardState } from "@/components/projects/card-state";
import { DraftField } from "@/components/projects/draft-field";
import { askColumn, FactRow, Middle } from "@/components/projects/parts";
import { AssigneeSheet, PickSheet } from "@/components/projects/pick-sheet";
import { WhoFace } from "@/components/projects/who-face";
import { api, type Id } from "@/lib/convex";
import { BOARD_LIMITS, COLUMN_LABEL, age, beingWorkedOn, handOver, notesWithheld, projectsToMoveTo, stateLine } from "@/lib/projects";
import { refusalOf } from "@/lib/refusal";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";
import { useCards, useMoveCard, useMyId, useNow, usePeople, useProjects } from "@/lib/use-projects";

// One card, whole: what it is, how the work on it stands, who does it and
// what came back (the web's card-sheet.tsx). One that waits for the
// person's yes sends them to the mate's chat, where that is answered.

export default function CardScreen() {
  const theme = useTheme();
  const router = useRouter();
  const account = useAccount();
  const { cardId, projectId } = useLocalSearchParams<{ cardId: string; projectId: string }>();
  const projects = useProjects(account._id);
  const all = projects instanceof Error ? undefined : projects;
  const project = all?.find((each) => each._id === projectId);
  const cards = useCards(projectId);
  const card = cards instanceof Error ? undefined : cards?.find((each) => each._id === cardId);
  const people = usePeople(account._id, project);
  const myId = useMyId();
  const isAdmin = useQuery(api.core.auth.index.isOrgAdmin, { organizationId: account._id }) === true;
  const myMates = useQuery(api.mates.index.list, { organizationId: account._id });
  const update = useMutation(api.mates.board.update);
  const start = useMutation(api.mates.board.start);
  const remove = useMutation(api.mates.board.remove);
  const move = useMoveCard(projectId);
  const now = useNow(60_000);
  const own = useMemo(
    () => new Set<string>([...(myMates ?? []).map((mate) => mate._id), ...(people?.outside ?? []).map((agent) => agent.id)]),
    [myMates, people],
  );
  const [picking, setPicking] = useState<"who" | "project" | null>(null);
  // Removed, or moved to another project: the screen is on its way out.
  const [left, setLeft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (projects instanceof Error || cards instanceof Error) return <Middle words="Could not load this card" />;
  if (!cards || (!card && (busy || left))) return <Middle />;
  if (!card) return <Middle words="This card is gone" />;

  const id = card._id as Id<"mateBoardCards">;
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(refusalOf(e, fallback));
    } finally {
      setBusy(false);
    }
  };

  const state = stateLine(card);
  // A yes is given in the mate's chat, not here.
  const begin = card.work?.approvalId ? null : handOver(card, own);
  const chat = card.work?.chat;
  const away = project ? projectsToMoveTo(all ?? [], project) : [];
  // As mates/board.ts decides it: an admin, or whose card it is, by their own hand, their mate's or their chat.
  const mayRemove = isAdmin || card.creator.id === myId || !!chat || own.has(card.creator.id);

  const askToRemove = () =>
    Alert.alert("Remove this card?", card.title, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () =>
          void run(async () => {
            await remove({ cardId: id });
            setLeft(true);
            router.back();
          }, "Could not remove it"),
      },
    ]);

  const heading = [styles.heading, { color: theme.inkFaint }];
  return (
    <>
      <Stack.Screen options={{ title: project?.name ?? "" }} />
      <ScrollView
        automaticallyAdjustKeyboardInsets
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={styles.page}>
        <DraftField
          label="Title"
          draftKey={`${card._id}:title`}
          saved={card.title}
          save={(title) => update({ cardId: id, title })}
          max={BOARD_LIMITS.TITLE_MAX}
          singleLine
          style={[styles.title, { color: theme.ink }]}
        />

        {state ? (
          <View accessibilityLiveRegion="polite" style={[styles.state, { backgroundColor: state.tone === "waiting" ? theme.warningFill : theme.muted }]}>
            <CardState card={card} whole />
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>
            {error}
          </Text>
        ) : null}
        {begin ? <Button label={begin} busy={busy} onPress={() => void run(() => start({ cardId: id }), "Could not start it")} /> : null}
        {chat ? (
          <Button
            label="Open chat"
            kind={card.needsYou ? "primary" : "quiet"}
            onPress={() => router.push({ pathname: "/mate/[mateId]", params: { mateId: chat.mateId } })}
          />
        ) : null}

        <View style={[styles.facts, { backgroundColor: theme.muted }]}>
          <FactRow
            first
            label="Column"
            value={COLUMN_LABEL[card.column]}
            onPress={() => askColumn("Move to", card.column, (to) => void run(() => move(card._id, to), "Could not move the card"))}
          />
          <FactRow
            label="Assigned to"
            value={card.assignee?.name ?? "No one"}
            face={card.assignee ? <WhoFace who={card.assignee} size={22} /> : null}
            onPress={beingWorkedOn(card) ? undefined : () => setPicking("who")}
          />
          {away.length > 0 ? <FactRow label="Project" value={project?.name ?? ""} onPress={() => setPicking("project")} /> : null}
          <FactRow label="Created by" value={`${card.creator.name}, ${age(now - card.createdAt)}`} face={<WhoFace who={card.creator} size={22} />} />
        </View>

        {notesWithheld(card) ? null : (
          <View>
            <Text style={heading}>Notes</Text>
            <DraftField
              label="Notes"
              draftKey={`${card._id}:notes`}
              saved={card.notes ?? ""}
              save={(notes) => update({ cardId: id, notes })}
              max={BOARD_LIMITS.NOTES_MAX}
              style={[styles.notes, { color: theme.ink, backgroundColor: theme.muted }]}
            />
          </View>
        )}

        {card.work?.result ? (
          <View>
            <Text style={heading}>Result</Text>
            {/* Plain text: an agent outside may have written it. */}
            <Text selectable style={[styles.result, { color: theme.ink }]}>
              {card.work.result}
            </Text>
          </View>
        ) : null}

        {mayRemove ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={askToRemove}
            style={({ pressed }) => [styles.remove, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
            <Text style={[styles.removeLabel, { color: theme.danger }]}>Remove card</Text>
          </Pressable>
        ) : null}
      </ScrollView>
      <AssigneeSheet
        open={picking === "who"}
        people={people}
        value={card.assignee}
        onClose={() => setPicking(null)}
        onPick={(who) => void run(() => update({ cardId: id, assignee: who && { kind: who.kind, id: who.id } }), "Could not change who does it")}
      />
      <PickSheet
        open={picking === "project"}
        title="Move to"
        sections={[{ title: "", data: away.map((each) => ({ key: each._id, name: each.name })) }]}
        onClose={() => setPicking(null)}
        onPick={(to) =>
          void run(async () => {
            await update({ cardId: id, projectId: to as Id<"mateProjects"> });
            setLeft(true);
            router.back();
          }, "Could not move the card")
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.page, paddingBottom: 48, gap: space.lg },
  title: { fontFamily: font.semibold, fontSize: 22, lineHeight: 28, minHeight: 44, paddingHorizontal: space.xs },
  state: { borderRadius: radius.md, padding: space.lg },
  facts: { borderRadius: radius.md, overflow: "hidden" },
  heading: { fontFamily: font.regular, fontSize: 13, marginBottom: space.sm, paddingHorizontal: space.xs },
  notes: { fontFamily: font.regular, fontSize: 16, lineHeight: 23, minHeight: 120, borderRadius: radius.md, paddingHorizontal: space.lg, paddingTop: 13, paddingBottom: 13, textAlignVertical: "top" },
  result: { fontFamily: font.regular, fontSize: 16, lineHeight: 24, paddingHorizontal: space.xs },
  error: { fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  remove: { marginTop: space.xl, minHeight: 52, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  removeLabel: { fontFamily: font.medium, fontSize: 16 },
});
