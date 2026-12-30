import { memo } from "react";
import { Pressable, StyleSheet, Switch, Text, View } from "react-native";
import type { Model } from "@/components/models/model-access";
import { ProviderLogo } from "@/components/provider-logo";
import { providerName } from "@/lib/mate-chat";
import { font, space, useTheme } from "@/lib/theme";
import { modelPrice, shortModelName } from "@/lib/usage";

// One model the organization may allow: the row opens everything about it,
// the switch is a decision of its own. Kept from drawing again unless its
// own facts change, since the list holds several hundred.

const RADIUS = 12;

export const ModelRow = memo(function ModelRow({
  model,
  inUse,
  enabled,
  canEdit,
  saving,
  first,
  last,
  onOpen,
  onToggle,
}: {
  model: Model;
  inUse: boolean;
  enabled: boolean;
  canEdit: boolean;
  saving: boolean;
  first: boolean;
  last: boolean;
  onOpen(model: Model): void;
  onToggle(modelId: string, enabled: boolean): void;
}) {
  const theme = useTheme();
  const name = shortModelName(model.name);
  const tier = model.tier ? ` · ${model.tier[0].toUpperCase()}${model.tier.slice(1)}` : "";
  // Dollars per 1M tokens, as the list's heading says.
  const price =
    model.price1mInput === 0 && model.price1mOutput === 0
      ? "Free"
      : `${modelPrice(model.price1mInput)} in, ${modelPrice(model.price1mOutput)} out`;
  return (
    <View
      style={[
        styles.row,
        { backgroundColor: theme.muted },
        first && styles.first,
        last && styles.last,
        !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
      ]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${providerName(model.provider)}, ${price} per 1M tokens${inUse ? ", in use" : ""}`}
        onPress={() => onOpen(model)}
        style={({ pressed }) => [styles.open, pressed && styles.pressed]}>
        <ProviderLogo provider={model.provider} size={22} />
        <View style={styles.text}>
          <View style={styles.title}>
            <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
              {name}
            </Text>
            {inUse ? (
              <View style={styles.badge}>
                <Text style={[styles.badgeLabel, { color: theme.positive }]}>In use</Text>
              </View>
            ) : null}
          </View>
          <Text numberOfLines={1} style={[styles.maker, { color: theme.inkSoft }]}>
            {providerName(model.provider)} · {price}
            {tier}
          </Text>
        </View>
      </Pressable>
      <Switch
        accessibilityLabel={`${name} enabled`}
        value={enabled}
        disabled={!canEdit || saving}
        onValueChange={(next) => onToggle(model.modelId, next)}
        trackColor={{ true: theme.positive }}
        style={styles.switch}
      />
    </View>
  );
});

/** A row still loading, in the same shape. */
export function ModelGhost({ index, count }: { index: number; count: number }) {
  const theme = useTheme();
  const fill = { backgroundColor: theme.mutedPressed };
  return (
    <View
      style={[
        styles.row,
        { backgroundColor: theme.muted },
        index === 0 && styles.first,
        index === count - 1 && styles.last,
        index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
      ]}>
      <View style={[styles.ghostMark, fill]} />
      <View style={styles.ghostText}>
        <View style={[styles.ghostName, fill, { width: `${38 + ((index * 29) % 38)}%` }]} />
        <View style={[styles.ghostMaker, fill]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // A switch puts itself at the top of a row unless told.
  switch: { alignSelf: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 64, paddingHorizontal: space.lg },
  first: { borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS },
  last: { borderBottomLeftRadius: RADIUS, borderBottomRightRadius: RADIUS },
  open: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 64, paddingVertical: space.sm },
  pressed: { opacity: 0.6 },
  text: { flex: 1, gap: 2 },
  title: { flexDirection: "row", alignItems: "center", gap: space.sm },
  name: { flexShrink: 1, fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
  maker: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  // The theme's positive at a tenth.
  badge: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1, backgroundColor: "rgba(0, 146, 98, 0.1)" },
  badgeLabel: { fontFamily: font.medium, fontSize: 12, lineHeight: 16 },
  ghostMark: { width: 22, height: 22, borderRadius: 6 },
  ghostText: { flex: 1, gap: space.sm },
  ghostName: { height: 12, borderRadius: 4 },
  ghostMaker: { width: 84, height: 10, borderRadius: 4 },
});
