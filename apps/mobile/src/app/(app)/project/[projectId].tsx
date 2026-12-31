import { useState } from "react";
import { Alert, Pressable, ScrollView, SectionList, StyleSheet, Text, TextInput, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
// One icon at a time; the types for this path come from tsconfig.json.
import { ArrowRightIcon } from "phosphor-react-native/src/icons/ArrowRight";
import { CardState } from "@/components/projects/card-state";
import { askColumn, Middle, PlusButton } from "@/components/projects/parts";
import { WhoFace } from "@/components/projects/who-face";
import { BOARD_COLUMNS, COLUMN_LABEL, age, boardSections, firstColumn, stateLine, whoKey, type BoardColumn, type Card, type Who } from "@/lib/projects";
import { refusalOf } from "@/lib/refusal";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";
import { useCards, useMoveCard, useNow, useProjects } from "@/lib/use-projects";

// One project's cards, a column at a time: the web's board made for a
// phone. A search looks through every column. A card opens on its own screen;
// held down, it offers the other columns.

function Named({ who }: { who: Who }) {
  const theme = useTheme();
  return (
    <View style={styles.named}>
      <WhoFace who={who} size={18} />
      <Text numberOfLines={1} style={[styles.small, styles.shrink, { color: theme.inkSoft }]}>
        {who.name}
      </Text>
    </View>
  );
}

function CardRow({ card, now, onOpen, onMove }: { card: Card; now: number; onOpen(): void; onMove(): void }) {
  const theme = useTheme();
  const given = card.assignee && whoKey(card.assignee) !== whoKey(card.creator) ? card.assignee : null;
  const label = [card.title, stateLine(card)?.label, card.assignee && `Assigned to ${card.assignee.name}`].filter(Boolean).join(". ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityActions={[{ name: "move", label: "Move" }]}
      onAccessibilityAction={onMove}
      onPress={onOpen}
      onLongPress={onMove}
      style={({ pressed }) => [styles.card, { backgroundColor: pressed ? theme.mutedPressed : card.needsYou ? theme.warningFill : theme.muted }]}>
      <Text numberOfLines={3} style={[styles.title, { color: theme.ink }]}>
        {card.title}
      </Text>
      <CardState card={card} />
      <View style={styles.foot}>
        <Named who={card.creator} />
        {given ? (
          <>
            <ArrowRightIcon size={12} color={theme.inkFaint} />
            <Named who={given} />
          </>
        ) : null}
        <Text style={[styles.small, styles.age, { color: theme.inkSoft }]}>{age(now - card.createdAt)}</Text>
      </View>
    </Pressable>
  );
}

export default function ProjectScreen() {
  const theme = useTheme();
  const router = useRouter();
  const account = useAccount();
  const { projectId } = useLocalSearchParams<{ projectId: string }>();
  const projects = useProjects(account._id);
  const project = projects instanceof Error ? undefined : projects?.find((each) => each._id === projectId);
  const cards = useCards(projectId);
  const move = useMoveCard(projectId);
  const now = useNow(60_000);
  const [column, setColumn] = useState<BoardColumn | null>(null);
  const [query, setQuery] = useState("");
  // Settled once, so that cards moving meanwhile never change the column under the reader.
  if (column === null && cards && !(cards instanceof Error)) setColumn(firstColumn(cards));

  if (projects instanceof Error || cards instanceof Error) return <Middle words="Could not load this project" />;
  if (projects && !project) return <Middle words="Project not found" />;
  if (!project || !cards || !column) return <Middle />;

  const searching = query.trim().length > 0;
  const askMove = (card: Card) =>
    askColumn(`Move "${card.title}"`, card.column, (to) => {
      move(card._id, to).catch((e: unknown) => Alert.alert("Not moved", refusalOf(e, "Check your connection and try again.")));
    });
  return (
    <>
      <Stack.Screen
        options={{
          title: project.name,
          headerRight: () => <PlusButton label="New card" onPress={() => router.push({ pathname: "/new-card", params: { projectId, column } })} />,
        }}
      />
      <SectionList
        automaticallyAdjustKeyboardInsets
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        stickySectionHeadersEnabled={false}
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={styles.list}
        sections={boardSections(cards, column, query)}
        keyExtractor={(card) => card._id}
        ListHeaderComponent={
          <View style={styles.head}>
            {cards.length > 0 ? (
              <TextInput
                accessibilityLabel="Search cards"
                value={query}
                onChangeText={setQuery}
                placeholder="Search"
                placeholderTextColor={theme.inkFaint}
                autoCorrect={false}
                clearButtonMode="while-editing"
                returnKeyType="search"
                style={[styles.search, { color: theme.ink, backgroundColor: theme.muted }]}
              />
            ) : null}
            {searching ? null : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll} contentContainerStyle={styles.chips}>
                {BOARD_COLUMNS.map((each) => {
                  const on = each === column;
                  const inIt = cards.filter((card) => card.column === each);
                  const waiting = inIt.some((card) => card.needsYou);
                  return (
                    <Pressable
                      key={each}
                      accessibilityRole="tab"
                      accessibilityLabel={`${COLUMN_LABEL[each]}, ${inIt.length}${waiting ? ", waiting for you" : ""}`}
                      accessibilityState={{ selected: on }}
                      onPress={() => setColumn(each)}
                      style={[styles.chip, { backgroundColor: on ? theme.ink : theme.muted }]}>
                      {waiting ? <View style={[styles.dot, { backgroundColor: theme.warning }]} /> : null}
                      <Text style={[styles.chipLabel, { color: on ? theme.onInk : theme.ink }]}>
                        {COLUMN_LABEL[each]} {inIt.length}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        }
        renderSectionHeader={({ section }) =>
          searching ? <Text style={[styles.heading, { color: theme.inkFaint }]}>{COLUMN_LABEL[section.column]}</Text> : null
        }
        renderSectionFooter={({ section }) =>
          section.data.length === 0 ? <Text style={[styles.none, { color: theme.inkSoft }]}>No cards</Text> : null
        }
        ListEmptyComponent={<Text style={[styles.none, { color: theme.inkSoft }]}>No matches</Text>}
        renderItem={({ item }) => (
          <CardRow
            card={item}
            now={now}
            onOpen={() => router.push({ pathname: "/card/[cardId]", params: { cardId: item._id, projectId } })}
            onMove={() => askMove(item)}
          />
        )}
      />
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.page, paddingTop: space.sm, paddingBottom: 48 },
  head: { gap: space.md, paddingBottom: space.md },
  search: { fontFamily: font.regular, fontSize: 16, minHeight: 44, borderRadius: radius.md, paddingHorizontal: space.lg },
  // Out to the screen's edges, so chips that scroll leave there.
  chipScroll: { marginHorizontal: -space.page },
  chips: { gap: space.sm, paddingHorizontal: space.page },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill },
  chipLabel: { fontFamily: font.medium, fontSize: 14 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  heading: { fontFamily: font.regular, fontSize: 13, paddingTop: space.sm, paddingBottom: space.sm },
  none: { fontFamily: font.regular, fontSize: 15, lineHeight: 21, textAlign: "center", paddingTop: 48 },
  card: { borderRadius: radius.md, padding: space.lg, gap: space.sm, marginBottom: space.sm },
  title: { fontFamily: font.medium, fontSize: 16, lineHeight: 22 },
  foot: { flexDirection: "row", alignItems: "center", gap: 6 },
  named: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 },
  shrink: { flexShrink: 1 },
  small: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  age: { marginLeft: "auto" },
});
