import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import type { PhoneMate, PhoneModels } from "../../../web/src/lib/phone-link/protocol";
import { Button } from "@/components/button";
import { Sheet } from "@/components/models/sheet";
import { ProviderLogo } from "@/components/provider-logo";
import { font, radius, space, useTheme } from "@/lib/theme";
import { useMac } from "./provider";

// What a mate on the Mac runs on. The Mac says what there is to choose from
// and refuses anything else; the cloud's is components/chat/model-sheet.tsx.

const wordsOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Try again.");

function Row({ label, provider, chosen, first, disabled, onPress }: { label: string; provider?: string; chosen: boolean; first: boolean; disabled: boolean; onPress(): void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: chosen, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
        pressed && { backgroundColor: theme.mutedPressed },
      ]}>
      {provider ? <ProviderLogo provider={provider} size={20} /> : null}
      <Text style={[styles.name, { color: theme.ink }]}>{label}</Text>
      {chosen ? <CheckIcon size={18} color={theme.ink} weight="bold" /> : null}
    </Pressable>
  );
}

function Models({ mate }: { mate: PhoneMate }) {
  const theme = useTheme();
  const mac = useMac();
  const mateId = mate.id;
  const [groups, setGroups] = useState<PhoneModels | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState<readonly string[]>([]);

  const load = useCallback(
    () =>
      mac.models(mateId).then(
        (next) => {
          setGroups(next);
          setError(null);
        },
        (failure: unknown) => setError(wordsOf(failure)),
      ),
    [mac, mateId],
  );
  useEffect(() => void load(), [load]);

  const pick = async (choice: { on: string; id: string; effort?: string }) => {
    setBusy(true);
    try {
      await mac.setModel(mateId, choice);
      await load();
    } catch (failure) {
      setError(wordsOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const problem = error ? (
    <Text accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>
      {error}
    </Text>
  ) : null;
  if (!groups) {
    if (!error) return <ActivityIndicator accessibilityLabel="Loading models" color={theme.inkFaint} style={styles.loading} />;
    return (
      <>
        {problem}
        <Button label="Try again" kind="quiet" onPress={() => void load()} />
      </>
    );
  }
  const group = groups.find((one) => one.models.some((model) => model.chosen));
  const chosen = group?.models.find((model) => model.chosen);
  return (
    <>
      {problem}
      {!groups.length ? <Text style={[styles.heading, { color: theme.inkFaint }]}>No models to choose from</Text> : null}
      {group && chosen?.efforts?.length ? (
        <>
          <Text accessibilityRole="header" style={[styles.heading, { color: theme.inkFaint }]}>
            Thinking
          </Text>
          <View style={[styles.group, { backgroundColor: theme.muted }]}>
            {chosen.efforts.map((effort, i) => (
              <Row
                key={effort.id}
                label={effort.name}
                chosen={effort.id === chosen.effort}
                first={i === 0}
                disabled={busy}
                onPress={() => void pick({ on: group.on, id: chosen.id, effort: effort.id })}
              />
            ))}
          </View>
        </>
      ) : null}
      {groups.map(({ on, name, models }) => {
        const open = older.includes(on);
        const shown = models.filter((model) => open || model.chosen || !model.older);
        return (
          <View key={on}>
            <Text accessibilityRole="header" style={[styles.heading, { color: theme.inkFaint }]}>
              {name}
            </Text>
            <View style={[styles.group, { backgroundColor: theme.muted }]}>
              {shown.map((model, i) => (
                <Row
                  key={model.id}
                  label={model.name}
                  provider={model.provider}
                  chosen={model.chosen === true}
                  first={i === 0}
                  disabled={busy}
                  onPress={() => {
                    if (!model.chosen) void pick({ on, id: model.id });
                  }}
                />
              ))}
              {shown.length < models.length ? (
                <Row label="Older models" chosen={false} first={shown.length === 0} disabled={false} onPress={() => setOlder((now) => [...now, on])} />
              ) : null}
            </View>
          </View>
        );
      })}
    </>
  );
}

export function MacModelSheet({ mate, open, onClose }: { mate: PhoneMate; open: boolean; onClose(): void }) {
  return (
    <Sheet open={open} title="Model" onClose={onClose}>
      {open ? <Models mate={mate} /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  loading: { paddingVertical: space.xxl },
  error: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, marginBottom: space.md },
  heading: { fontFamily: font.regular, fontSize: 13, marginTop: space.lg, marginBottom: space.xs },
  group: { borderRadius: radius.md, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 52, paddingHorizontal: space.lg, paddingVertical: space.sm },
  name: { flex: 1, fontFamily: font.medium, fontSize: 16 },
});
