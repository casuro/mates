import { useCallback, useMemo, useState } from "react";
import { ActionSheetIOS, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useQuery } from "convex/react";
// One icon at a time; the types for these paths come from tsconfig.json.
import { ArrowsDownUpIcon } from "phosphor-react-native/src/icons/ArrowsDownUp";
import { MagnifyingGlassIcon } from "phosphor-react-native/src/icons/MagnifyingGlass";
import { useModelAccess, type Model } from "@/components/models/model-access";
import { ModelDetails } from "@/components/models/model-details";
import { ModelGhost, ModelRow } from "@/components/models/model-row";
import { TaskModels } from "@/components/models/task-models";
import { api } from "@/lib/convex";
import { useAccount } from "@/lib/session";
import { font, space, useTheme } from "@/lib/theme";

// The web's Settings > Models: the model each kind of work runs on, and
// which models the organization allows at all. The registry holds several
// hundred, so the page is one list and the rest of it is that list's head.

const SORTS = ["Smartest first", "Cheapest first", "A to Z"] as const;
type Sort = (typeof SORTS)[number];
const SHOWN = ["All", "Enabled", "In use"] as const;
type Shown = (typeof SHOWN)[number];

const GHOSTS = 8;
const NONE: Model[] = [];

export default function Models() {
  const theme = useTheme();
  const organizationId = useAccount()._id;
  const models = useQuery(api.ai.models.list, { all: true });
  const inUse = useQuery(api.ai.models.inUse, { organizationId });
  const { access, asked, isAdmin, toggle } = useModelAccess();
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState<Shown>("All");
  const [sort, setSort] = useState<Sort>("Smartest first");
  const [detail, setDetail] = useState<{ model: Model; open: boolean } | null>(null);

  // The rows wait for the switches too, so none is drawn on and then off.
  const loading = models === undefined || access === undefined || inUse === undefined;
  const isOn = useCallback((m: Model) => asked[m.modelId] ?? access?.[m.modelId] ?? m.inCatalog, [asked, access]);

  const rows = useMemo(() => {
    if (!models || !access || !inUse) return NONE;
    const needle = search.trim().toLowerCase();
    const matched = models.filter((m) => {
      // As the server has it, so a switch it refuses never moves the row.
      if (shown === "Enabled" && !(access[m.modelId] ?? m.inCatalog)) return false;
      if (shown === "In use" && !inUse[m.modelId]) return false;
      return !needle || `${m.name}\n${m.modelId}\n${m.provider}`.toLowerCase().includes(needle);
    });
    if (sort === "Cheapest first") matched.sort((a, b) => a.price1mInput + a.price1mOutput - (b.price1mInput + b.price1mOutput));
    if (sort === "A to Z") matched.sort((a, b) => a.name.localeCompare(b.name));
    // "Smartest first" is the query's own order.
    return matched;
  }, [models, access, inUse, search, shown, sort]);

  const open = useCallback((model: Model) => setDetail({ model, open: true }), []);
  const change = useCallback((modelId: string, enabled: boolean) => void toggle(modelId, enabled), [toggle]);

  const chooseSort = () =>
    ActionSheetIOS.showActionSheetWithOptions(
      { options: [...SORTS, "Cancel"], cancelButtonIndex: SORTS.length },
      (index) => {
        if (index < SORTS.length) setSort(SORTS[index]);
      },
    );

  const heading = [styles.heading, { color: theme.inkFaint }];
  return (
    <>
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        style={{ backgroundColor: theme.background }}
        contentContainerStyle={styles.page}
        data={rows}
        keyExtractor={(m) => m._id}
        initialNumToRender={12}
        renderItem={({ item, index }) => (
          <ModelRow
            model={item}
            inUse={(inUse?.[item.modelId] ?? 0) > 0}
            enabled={isOn(item)}
            canEdit={isAdmin}
            saving={item.modelId in asked}
            first={index === 0}
            last={index === rows.length - 1}
            onOpen={open}
            onToggle={change}
          />
        )}
        // An element, not a component: made anew each render it would drop the search field's focus.
        ListHeaderComponent={
          <View>
            <Text style={heading}>Model for each kind of work</Text>
            <TaskModels />
            <View style={[styles.section, styles.headings]}>
              <Text style={heading}>Allowed models</Text>
              <Text style={heading}>Price per 1M tokens</Text>
            </View>
            <View style={[styles.search, { backgroundColor: theme.muted }]}>
              <MagnifyingGlassIcon size={18} color={theme.inkSoft} />
              <TextInput
                accessibilityLabel="Search models"
                value={search}
                onChangeText={setSearch}
                placeholder="Search"
                placeholderTextColor={theme.inkFaint}
                autoCapitalize="none"
                autoCorrect={false}
                clearButtonMode="while-editing"
                returnKeyType="search"
                style={[styles.input, { color: theme.ink }]}
              />
            </View>
            <View style={styles.controls}>
              <View style={[styles.segments, { backgroundColor: theme.muted }]}>
                {SHOWN.map((option) => {
                  const on = option === shown;
                  return (
                    <Pressable
                      key={option}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      hitSlop={{ top: 6, bottom: 6 }}
                      onPress={() => setShown(option)}
                      style={[styles.segment, on && { backgroundColor: theme.ink }]}>
                      <Text style={[styles.control, { color: on ? theme.onInk : theme.ink }]}>{option}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Sort, ${sort}`}
                hitSlop={{ top: 6, bottom: 6 }}
                onPress={chooseSort}
                style={({ pressed }) => [styles.sort, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
                <ArrowsDownUpIcon size={14} color={theme.ink} />
                <Text numberOfLines={1} style={[styles.control, styles.sortLabel, { color: theme.ink }]}>
                  {sort}
                </Text>
              </Pressable>
            </View>
          </View>
        }
        ListEmptyComponent={
          loading ? (
            <View accessible accessibilityLabel="Loading">
              {Array.from({ length: GHOSTS }, (_, i) => (
                <ModelGhost key={i} index={i} count={GHOSTS} />
              ))}
            </View>
          ) : (
            <Text style={[styles.empty, { color: theme.inkSoft }]}>
              {search.trim() ? `No model called "${search.trim()}"` : "No models here"}
            </Text>
          )
        }
      />
      {detail ? (
        <ModelDetails
          model={detail.model}
          open={detail.open}
          enabled={isOn(detail.model)}
          canEdit={isAdmin}
          saving={detail.model.modelId in asked}
          onToggle={change}
          onClose={() => setDetail({ ...detail, open: false })}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.page, paddingBottom: space.xxl },
  heading: { fontFamily: font.regular, fontSize: 13, marginBottom: space.sm, paddingHorizontal: space.xs },
  section: { marginTop: 28 },
  headings: { flexDirection: "row", justifyContent: "space-between" },
  search: { flexDirection: "row", alignItems: "center", gap: space.sm, height: 44, borderRadius: 12, paddingHorizontal: space.md },
  input: { flex: 1, height: 44, fontFamily: font.regular, fontSize: 16 },
  controls: { flexDirection: "row", justifyContent: "space-between", gap: space.sm, marginTop: space.sm, marginBottom: space.md },
  segments: { flexDirection: "row", borderRadius: 10, padding: 2 },
  segment: { height: 32, justifyContent: "center", borderRadius: 8, paddingHorizontal: space.md },
  control: { fontFamily: font.medium, fontSize: 14 },
  sort: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 6, height: 36, borderRadius: 10, paddingHorizontal: space.md },
  sortLabel: { flexShrink: 1 },
  empty: { paddingVertical: 56, textAlign: "center", fontFamily: font.regular, fontSize: 15 },
});
