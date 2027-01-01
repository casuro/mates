import { useState, type ReactNode } from "react";
import { ActivityIndicator, Modal, Pressable, SectionList, StyleSheet, Text, TextInput, View } from "react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import { UserCircleIcon } from "phosphor-react-native/src/icons/UserCircle";
import { whoKey, type BoardPeople, type Who } from "@/lib/projects";
import { font, radius, space, useTheme } from "@/lib/theme";
import { WhoFace } from "./who-face";

// One of a list, picked on a sheet: who does a card, or the project it goes to.

type Option = { key: string; name: string; face?: ReactNode };

/** More names than this and the list gets a search field. */
const SEARCH_FROM = 8;

export function PickSheet({
  open,
  title,
  sections,
  chosen,
  onPick,
  onClose,
}: {
  open: boolean;
  title: string;
  /** Undefined while they load. */
  sections: { title: string; data: Option[] }[] | undefined;
  chosen?: string;
  onPick(key: string): void;
  onClose(): void;
}) {
  const theme = useTheme();
  const [query, setQuery] = useState("");
  const count = (sections ?? []).reduce((sum, section) => sum + section.data.length, 0);
  const needle = query.trim().toLowerCase();
  const shown = (sections ?? [])
    .map((section) => ({ ...section, data: section.data.filter((option) => option.name.toLowerCase().includes(needle)) }))
    .filter((section) => section.data.length > 0);
  const close = () => {
    setQuery("");
    onClose();
  };
  return (
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
      <View style={[styles.sheet, { backgroundColor: theme.background }]}>
        <View style={styles.head}>
          <Text accessibilityRole="header" numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.title, { color: theme.ink }]}>
            {title}
          </Text>
          <Pressable accessibilityRole="button" hitSlop={10} onPress={close} style={styles.done}>
            <Text maxFontSizeMultiplier={1.4} style={[styles.title, { color: theme.ink }]}>
              Cancel
            </Text>
          </Pressable>
        </View>
        {count >= SEARCH_FROM ? (
          <TextInput
            accessibilityLabel="Search"
            value={query}
            onChangeText={setQuery}
            placeholder="Search"
            placeholderTextColor={theme.inkFaint}
            autoCorrect={false}
            clearButtonMode="while-editing"
            style={[styles.search, { color: theme.ink, backgroundColor: theme.muted }]}
          />
        ) : null}
        <SectionList
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          stickySectionHeadersEnabled={false}
          contentContainerStyle={styles.list}
          sections={shown}
          keyExtractor={(option) => option.key}
          ListEmptyComponent={
            sections ? (
              <Text style={[styles.none, { color: theme.inkSoft }]}>No matches</Text>
            ) : (
              <ActivityIndicator color={theme.inkFaint} style={styles.loading} />
            )
          }
          renderSectionHeader={({ section }) =>
            section.title ? <Text style={[styles.heading, { color: theme.inkFaint }]}>{section.title}</Text> : null
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={item.name}
              accessibilityState={{ selected: item.key === chosen }}
              onPress={() => {
                close();
                if (item.key !== chosen) onPick(item.key);
              }}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.muted }]}>
              {item.face}
              <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
                {item.name}
              </Text>
              {item.key === chosen ? <CheckIcon size={18} color={theme.ink} weight="bold" /> : null}
            </Pressable>
          )}
        />
      </View>
    </Modal>
  );
}

const NO_ONE = "none";

/** Who does a card: a teammate, a mate or an outside agent, or no one. */
export function AssigneeSheet({
  open,
  people,
  value,
  onPick,
  onClose,
}: {
  open: boolean;
  people: BoardPeople | undefined;
  value: Who | undefined;
  onPick(who: Who | null): void;
  onClose(): void;
}) {
  const theme = useTheme();
  const option = (who: Who): Option => ({ key: whoKey(who), name: who.name, face: <WhoFace who={who} size={32} /> });
  return (
    <PickSheet
      open={open}
      title="Assign to"
      chosen={value ? whoKey(value) : NO_ONE}
      onClose={onClose}
      onPick={(key) => {
        const who = people && [...people.users, ...people.mates, ...people.outside].find((each) => whoKey(each) === key);
        onPick(who ?? null);
      }}
      sections={
        people && [
          { title: "", data: [{ key: NO_ONE, name: "No one", face: <UserCircleIcon size={32} color={theme.inkFaint} /> }] },
          { title: "People", data: people.users.map(option) },
          { title: "Mates", data: people.mates.map(option) },
          { title: "Agents", data: people.outside.map(option) },
        ]
      }
    />
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  head: { height: 56, alignItems: "center", justifyContent: "center", paddingHorizontal: 88 },
  title: { fontFamily: font.medium, fontSize: 17 },
  done: { position: "absolute", right: space.lg, height: 44, justifyContent: "center" },
  search: { fontFamily: font.regular, fontSize: 16, minHeight: 44, borderRadius: radius.md, paddingHorizontal: space.lg, marginHorizontal: space.page, marginBottom: space.sm },
  list: { paddingHorizontal: space.sm, paddingBottom: 48 },
  heading: { fontFamily: font.regular, fontSize: 13, paddingHorizontal: space.md, paddingTop: space.lg, paddingBottom: space.xs },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 52, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md },
  name: { flex: 1, fontFamily: font.regular, fontSize: 16, lineHeight: 21 },
  none: { fontFamily: font.regular, fontSize: 15, textAlign: "center", paddingTop: 48 },
  loading: { paddingTop: 48 },
});
