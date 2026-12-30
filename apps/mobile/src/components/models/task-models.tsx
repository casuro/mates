import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import { refusal } from "@/components/models/model-access";
import { Sheet } from "@/components/models/sheet";
import { ProviderLogo } from "@/components/provider-logo";
import { api } from "@/lib/convex";
import { useAccount } from "@/lib/session";
import { font, space, useTheme } from "@/lib/theme";

// The model each kind of work runs on: a row that says it, and a sheet with
// one model for the lot or one for each task (the web's task-cards.tsx).
// Anyone in the organization reads it; its admins choose.

type Config = FunctionReturnType<typeof api.lib.ai.settings.getEffectiveModelConfig>;
type Group = Config["groups"][number];

/** The kinds of work, by their registry group (convex/lib/ai/registry.ts). */
const KINDS = [{ key: "generation", title: "Content" }] as const;

/** What a kind of work runs on, in a few words. */
function summary(config: Config, group: Group): string {
  if (group.override) return config.catalog.find((m) => m.id === group.override)?.label ?? group.override;
  const changed = group.sites.filter((site) => site.override).length;
  return changed > 0 ? `${changed} of ${group.sites.length} tasks changed` : "Mates' defaults";
}

export function TaskModels() {
  const theme = useTheme();
  const organizationId = useAccount()._id;
  const config = useQuery(api.lib.ai.settings.getEffectiveModelConfig, { organizationId });
  const [openKey, setOpenKey] = useState<string | null>(null);
  return (
    <View style={[styles.group, { backgroundColor: theme.muted }]}>
      {KINDS.map(({ key, title }, i) => {
        const group = config?.groups.find((g) => g.key === key);
        return (
          <View key={key}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ busy: !group }}
              disabled={!group}
              onPress={() => setOpenKey(key)}
              style={({ pressed }) => [
                styles.row,
                i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
                pressed && { backgroundColor: theme.mutedPressed },
              ]}>
              <Text style={[styles.label, { color: theme.ink }]}>{title}</Text>
              {config && group ? (
                <Text numberOfLines={1} style={[styles.value, { color: theme.inkSoft }]}>
                  {summary(config, group)}
                </Text>
              ) : (
                <View style={[styles.ghost, { backgroundColor: theme.mutedPressed }]} />
              )}
              <CaretRightIcon size={14} color={theme.inkFaint} weight="bold" />
            </Pressable>
            {config && group ? (
              <TaskSheet title={title} config={config} group={group} open={openKey === key} onClose={() => setOpenKey(null)} />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function TaskSheet({
  title,
  config,
  group,
  open,
  onClose,
}: {
  title: string;
  config: Config;
  group: Group;
  open: boolean;
  onClose(): void;
}) {
  const theme = useTheme();
  const organizationId = useAccount()._id;
  const setOverride = useMutation(api.lib.ai.settings.setOverride);
  const clearOverride = useMutation(api.lib.ai.settings.clearOverride);
  /** The group or task whose choices are up. */
  const [picking, setPicking] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const labelOf = (id: string) => config.catalog.find((m) => m.id === id)?.label ?? id;
  const providerOf = (id: string) => config.catalog.find((m) => m.id === id)?.provider ?? id.split("/")[0];
  const site = group.sites.find((s) => s.key === picking);
  const choice =
    picking === group.key
      ? { title: `One model for all ${group.sites.length}`, value: group.override, none: "Per task", options: group.selectable }
      : site
        ? { title: site.label, value: site.override, none: group.override ? "Follow group" : "Default", options: site.selectable }
        : null;

  const close = () => {
    setPicking(null);
    setError(null);
    onClose();
  };

  const pick = async (key: string, model: string | null) => {
    setPicking(null);
    setError(null);
    setSaving(key);
    try {
      if (model === null) await clearOverride({ organizationId, key });
      else await setOverride({ organizationId, key, model });
    } catch (thrown) {
      setError(refusal(thrown, "Could not update the model. Try again."));
    } finally {
      setSaving(null);
    }
  };

  if (choice && picking) {
    const rows = [
      { id: null, label: choice.none, provider: null },
      ...choice.options.map((m) => ({ id: m.id, label: m.label, provider: m.provider })),
    ];
    return (
      <Sheet open={open} title={choice.title} onClose={close} onBack={() => setPicking(null)}>
        <View style={[styles.group, { backgroundColor: theme.muted }]}>
          {rows.map((row, i) => {
            const current = row.id === choice.value;
            return (
              <Pressable
                key={row.id ?? "none"}
                accessibilityRole="button"
                accessibilityState={{ selected: current }}
                onPress={() => (current ? setPicking(null) : void pick(picking, row.id))}
                style={({ pressed }) => [
                  styles.row,
                  i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
                  pressed && { backgroundColor: theme.mutedPressed },
                ]}>
                {row.provider ? <ProviderLogo provider={row.provider} size={20} /> : null}
                <Text numberOfLines={1} style={[styles.label, styles.grow, { color: theme.ink }]}>
                  {row.label}
                </Text>
                {current ? <CheckIcon size={18} color={theme.ink} weight="bold" /> : null}
              </Pressable>
            );
          })}
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} title={title} onClose={close}>
      {error ? (
        <Text accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>
          {error}
        </Text>
      ) : null}
      <View style={[styles.group, { backgroundColor: theme.muted }]}>
        <TaskRow
          first
          label={`One model for all ${group.sites.length}`}
          model={group.override ? labelOf(group.override) : "Per task"}
          provider={group.override ? providerOf(group.override) : null}
          saving={saving === group.key}
          onPress={config.canEdit ? () => setPicking(group.key) : undefined}
        />
      </View>
      <Text style={[styles.heading, { color: theme.inkFaint }]}>{group.override ? "Exceptions" : "Each task"}</Text>
      <View style={[styles.group, { backgroundColor: theme.muted }]}>
        {group.sites.map((s, i) => (
          <TaskRow
            key={s.key}
            first={i === 0}
            label={s.label}
            model={labelOf(s.effectiveModel)}
            provider={providerOf(s.effectiveModel)}
            warning={s.ignoredOverride?.reason}
            saving={saving === s.key}
            onPress={config.canEdit && s.perOrg ? () => setPicking(s.key) : undefined}
          />
        ))}
      </View>
    </Sheet>
  );
}

function TaskRow({
  label,
  model,
  provider,
  warning,
  saving,
  first,
  onPress,
}: {
  label: string;
  model: string;
  provider: string | null;
  /** Why the model chosen here is not the one running. */
  warning?: string;
  saving: boolean;
  first: boolean;
  /** Without it the row only reads. */
  onPress?(): void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessible
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityLabel={`${label}, ${model}${warning ? `, ${warning}` : ""}`}
      accessibilityState={{ busy: saving }}
      disabled={!onPress || saving}
      onPress={onPress}
      style={({ pressed }) => [
        styles.task,
        !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
        pressed && { backgroundColor: theme.mutedPressed },
      ]}>
      <View style={styles.taskText}>
        <Text style={[styles.label, { color: theme.ink }]}>{label}</Text>
        <View style={styles.model}>
          {provider ? <ProviderLogo provider={provider} size={14} /> : null}
          <Text numberOfLines={1} style={[styles.modelName, { color: theme.inkSoft }]}>
            {model}
          </Text>
        </View>
        {warning ? <Text style={[styles.warning, { color: theme.danger }]}>{warning}</Text> : null}
      </View>
      {saving ? (
        <ActivityIndicator color={theme.inkFaint} />
      ) : onPress ? (
        <CaretRightIcon size={14} color={theme.inkFaint} weight="bold" />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  group: { borderRadius: 12, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 52, paddingHorizontal: space.lg, paddingVertical: space.sm },
  label: { fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
  grow: { flex: 1 },
  value: { flex: 1, textAlign: "right", fontFamily: font.regular, fontSize: 15 },
  ghost: { width: 112, height: 12, borderRadius: 4, marginLeft: "auto" },
  heading: { fontFamily: font.regular, fontSize: 13, marginTop: space.xxl, marginBottom: space.sm, paddingHorizontal: space.xs },
  error: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, marginBottom: space.md },
  task: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 64, paddingHorizontal: space.lg, paddingVertical: space.md },
  taskText: { flex: 1, gap: 3 },
  model: { flexDirection: "row", alignItems: "center", gap: 6 },
  modelName: { flexShrink: 1, fontFamily: font.regular, fontSize: 14, lineHeight: 19 },
  warning: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
});
