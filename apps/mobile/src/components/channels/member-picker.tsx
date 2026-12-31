import { useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useQuery } from "convex/react";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import { MagnifyingGlassIcon } from "phosphor-react-native/src/icons/MagnifyingGlass";
import { Face } from "@/components/face";
import type { Who } from "@/lib/channels";
import { api } from "@/lib/convex";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";

// Who can be added to a channel, in one searchable list, as the web's picker
// has it (new-channel-dialog.tsx MemberPicker). With "Include their mate" on
// it lists people only, and each comes with the mate that takes their
// requests; off, the mates the person can reach are listed too, their own first.
export function MemberPicker({
  picked,
  onPicked,
  withMates,
  onWithMates,
  exclude,
  disabled = false,
}: {
  picked: readonly Who[];
  onPicked(picked: Who[]): void;
  withMates: boolean;
  onWithMates(on: boolean): void;
  /** Who is in already. */
  exclude?: ReadonlySet<string>;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const account = useAccount();
  const people = useQuery(api.mates.directory.people, { organizationId: account._id });
  const mates = useQuery(api.mates.directory.mates, { organizationId: account._id });
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const matches = (...fields: string[]) => !term || fields.some((field) => field.toLowerCase().includes(term));

  const rows: { who: Who; hint: string; order: number }[] = [
    ...(mates ?? [])
      .filter((mate) => !withMates && matches(mate.name, mate.ownerName))
      .map((mate) => ({
        who: { principalId: mate.principalId, name: mate.name, kind: "agent" as const, you: false, look: mate.look },
        hint: mate.yours ? "Your mate" : mate.ownerName ? `${mate.ownerName}'s mate` : "Mate",
        order: mate.yours ? 0 : 1,
      })),
    ...(people ?? [])
      .filter((person) => matches(person.name, person.email))
      .map((person) => ({
        who: { principalId: person.principalId, name: person.name, kind: "user" as const, you: false },
        hint: person.email === person.name ? "" : person.email,
        order: 1,
      })),
  ]
    .filter((row) => !exclude?.has(row.who.principalId))
    .sort((a, b) => a.order - b.order || a.who.name.localeCompare(b.who.name));
  const loading = people === undefined || mates === undefined;

  const toggle = (who: Who) =>
    onPicked(
      picked.some((p) => p.principalId === who.principalId)
        ? picked.filter((p) => p.principalId !== who.principalId)
        : [...picked, who],
    );
  const label = withMates ? "Search people" : "Search people and mates";
  const nobody = term ? "Nobody matches." : withMates ? "No people to add. Turn off Include their mate to pick mates." : "Nobody to add.";

  return (
    <View style={styles.fill}>
      <View style={styles.top}>
        <View style={[styles.search, { backgroundColor: theme.muted }]}>
          <MagnifyingGlassIcon size={18} color={theme.inkSoft} />
          <TextInput
            accessibilityLabel={label}
            value={search}
            onChangeText={setSearch}
            placeholder={label}
            placeholderTextColor={theme.inkFaint}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            returnKeyType="search"
            style={[styles.input, { color: theme.ink }]}
          />
        </View>
        <View style={styles.include}>
          <Text style={[styles.includeLabel, { color: theme.ink }]}>Include their mate</Text>
          <Switch
            accessibilityLabel="Include their mate"
            value={withMates}
            disabled={disabled}
            onValueChange={(on) => {
              // Turned on, the mates picked by hand come off: everyone brings theirs.
              if (on) onPicked(picked.filter((p) => p.kind === "user"));
              onWithMates(on);
            }}
            trackColor={{ true: theme.positive }}
          />
        </View>
      </View>
      <FlatList
        data={loading ? [] : rows}
        keyExtractor={(row) => row.who.principalId}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={styles.list}
        renderItem={({ item: { who, hint } }) => {
          const on = picked.some((p) => p.principalId === who.principalId);
          return (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on, disabled }}
              accessibilityLabel={hint ? `${who.name}, ${hint}` : who.name}
              disabled={disabled}
              onPress={() => toggle(who)}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.muted }]}>
              <Face who={who} size={36} />
              <View style={styles.text}>
                <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
                  {who.name}
                </Text>
                {hint ? (
                  <Text numberOfLines={1} style={[styles.hint, { color: theme.inkSoft }]}>
                    {hint}
                  </Text>
                ) : null}
              </View>
              <View style={[styles.tick, on ? { backgroundColor: theme.ink, borderColor: theme.ink } : { borderColor: theme.ringFocus }]}>
                {on ? <CheckIcon size={13} color={theme.onInk} weight="bold" /> : null}
              </View>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          loading ? (
            <ActivityIndicator color={theme.inkFaint} style={styles.loading} />
          ) : (
            <Text style={[styles.empty, { color: theme.inkSoft }]}>{nobody}</Text>
          )
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { paddingHorizontal: space.page, paddingTop: space.sm },
  search: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 44, borderRadius: radius.md, paddingHorizontal: space.md },
  input: { flex: 1, fontFamily: font.regular, fontSize: 16, paddingVertical: 10 },
  include: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 56, paddingHorizontal: space.xs },
  includeLabel: { flex: 1, fontFamily: font.regular, fontSize: 16 },
  list: { paddingHorizontal: space.sm, paddingBottom: 48 },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 56, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: font.medium, fontSize: 16 },
  hint: { fontFamily: font.regular, fontSize: 13 },
  tick: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  loading: { marginTop: space.xxl },
  empty: { fontFamily: font.regular, fontSize: 15, lineHeight: 21, textAlign: "center", padding: space.xxl },
});
