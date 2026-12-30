import type { ReactNode } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";
import type { Icon } from "phosphor-react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { FileIcon } from "phosphor-react-native/src/icons/File";
import { ImageIcon } from "phosphor-react-native/src/icons/Image";
import { LightbulbIcon } from "phosphor-react-native/src/icons/Lightbulb";
import { LightningIcon } from "phosphor-react-native/src/icons/Lightning";
import { TextTIcon } from "phosphor-react-native/src/icons/TextT";
import { WaveformIcon } from "phosphor-react-native/src/icons/Waveform";
import type { Model } from "@/components/models/model-access";
import { Sheet } from "@/components/models/sheet";
import { ProviderLogo } from "@/components/provider-logo";
import { providerName } from "@/lib/mate-chat";
import { font, space, useTheme } from "@/lib/theme";
import { modelPrice, reasoningRating, shortModelName, speedRating } from "@/lib/usage";

// Everything about one model, and whether the organization allows it: the
// web's model drawer (apps/web/src/app/settings/models/model-details.tsx).

const MODALITIES: { id: string; label: string; icon: Icon }[] = [
  { id: "text", label: "Text", icon: TextTIcon },
  { id: "image", label: "Image", icon: ImageIcon },
  { id: "file", label: "File", icon: FileIcon },
  { id: "audio", label: "Audio", icon: WaveformIcon },
];

const labels = (supported: string[]) =>
  MODALITIES.filter((m) => supported.includes(m.id))
    .map((m) => m.label)
    .join(", ") || "Text";

const fixed = (value: number | undefined, digits: number, before = "", after = "") =>
  value === undefined ? "-" : `${before}${value.toFixed(digits)}${after}`;
const tokens = (value: number | undefined) => (value ? `${value.toLocaleString("en-US")} tokens` : "-");
const yes = (value: boolean) => (value ? "Yes" : "No");

function Modalities({ supported }: { supported: string[] }) {
  const theme = useTheme();
  return (
    <View style={styles.glyphs}>
      {MODALITIES.map(({ id, icon: Glyph }) => {
        const on = supported.includes(id);
        return (
          <View key={id} style={[styles.glyph, { backgroundColor: on ? theme.ink : theme.mutedPressed }]}>
            <Glyph size={13} color={on ? theme.onInk : theme.inkFaint} weight={on ? "bold" : "regular"} />
            {on ? null : <View style={[styles.strike, { backgroundColor: theme.inkFaint }]} />}
          </View>
        );
      })}
    </View>
  );
}

function Meter({ filled, of, icon: Mark }: { filled: number; of: number; icon: Icon }) {
  const theme = useTheme();
  return (
    <View style={styles.meter}>
      {Array.from({ length: of }, (_, i) => (
        <View key={i} style={i < filled ? null : styles.unlit}>
          <Mark size={16} color={theme.ink} weight="fill" />
        </View>
      ))}
    </View>
  );
}

function Stat({ label, caption, children }: { label: string; caption: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View accessible accessibilityLabel={`${label}: ${caption}`} style={[styles.stat, { backgroundColor: theme.muted }]}>
      <Text style={[styles.statLabel, { color: theme.inkSoft }]}>{label}</Text>
      <View style={styles.statMark}>{children}</View>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[styles.statCaption, { color: theme.ink }]}>
        {caption}
      </Text>
    </View>
  );
}

export function ModelDetails({
  model,
  open,
  enabled,
  canEdit,
  saving,
  onToggle,
  onClose,
}: {
  /** Kept while the sheet slides away. */
  model: Model;
  open: boolean;
  enabled: boolean;
  canEdit: boolean;
  saving: boolean;
  onToggle(modelId: string, enabled: boolean): void;
  onClose(): void;
}) {
  const theme = useTheme();
  const speed = speedRating(model.outputTokensPerSecond);
  const reasoning = reasoningRating(model.intelligence);
  const facts: [string, string][] = [
    ["Input price", `${modelPrice(model.price1mInput)} / 1M`],
    ["Output price", `${modelPrice(model.price1mOutput)} / 1M`],
    ...(model.price1mCacheRead === undefined
      ? []
      : ([["Cache read", `${modelPrice(model.price1mCacheRead)} / 1M`]] as [string, string][])),
    ["Context window", tokens(model.contextLength)],
    ["Max output", tokens(model.maxCompletionTokens)],
    ["Intelligence index", fixed(model.intelligence, 1)],
    ["Cost per task", fixed(model.costPerTask, 4, "$")],
    ["Coding index", fixed(model.codingIndex, 1)],
    ["Math index", fixed(model.mathIndex, 1)],
    ["Time to first token", fixed(model.timeToFirstTokenSeconds, 2, "", "s")],
    ["Tools", yes(model.supportsTools)],
    ["Reasoning control", yes(model.supportsReasoning)],
    ["Structured output", yes(model.supportsStructuredOutputs)],
  ];

  return (
    <Sheet open={open} title="Model" onClose={onClose}>
      <View style={styles.head}>
        <ProviderLogo provider={model.provider} size={36} />
        <View style={styles.headText}>
          <Text style={[styles.maker, { color: theme.inkSoft }]}>{providerName(model.provider)}</Text>
          <Text style={[styles.name, { color: theme.ink }]}>{shortModelName(model.name)}</Text>
          <Text selectable style={[styles.id, { color: theme.inkFaint }]}>
            {model.modelId}
          </Text>
        </View>
      </View>

      <View style={[styles.access, { backgroundColor: theme.muted }]}>
        <Text style={[styles.accessLabel, { color: theme.ink }]}>
          {enabled ? "Available to this organization" : "Not available"}
        </Text>
        {canEdit ? (
          <Switch
            accessibilityLabel="Available to this organization"
            value={enabled}
            disabled={saving}
            onValueChange={(next) => onToggle(model.modelId, next)}
            trackColor={{ true: theme.positive }}
            style={styles.switch}
          />
        ) : null}
      </View>

      <View style={styles.stats}>
        <View style={styles.pair}>
          <Stat label="Input" caption={labels(model.inputModalities)}>
            <Modalities supported={model.inputModalities} />
          </Stat>
          <Stat label="Output" caption={labels(model.outputModalities)}>
            <Modalities supported={model.outputModalities} />
          </Stat>
        </View>
        <View style={styles.pair}>
          <Stat
            label="Speed"
            caption={speed ? `${speed.label} · ${Math.round(model.outputTokensPerSecond ?? 0)} tok/s` : "Not rated"}>
            <Meter filled={speed?.filled ?? 0} of={4} icon={LightningIcon} />
          </Stat>
          <Stat
            label="Reasoning"
            caption={reasoning ? `${reasoning.label} · index ${fixed(model.intelligence, 1)}` : "Not rated"}>
            <Meter filled={reasoning?.filled ?? 0} of={5} icon={LightbulbIcon} />
          </Stat>
        </View>
      </View>

      <View style={[styles.facts, { borderColor: theme.hairline }]}>
        {facts.map(([label, value], i) => (
          <View
            key={label}
            accessible
            style={[styles.fact, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline }]}>
            <Text style={[styles.factLabel, { color: theme.inkSoft }]}>{label}</Text>
            <Text style={[styles.factValue, { color: theme.ink }]}>{value}</Text>
          </View>
        ))}
      </View>

      {model.description ? (
        <Text style={[styles.description, { color: theme.inkSoft }]}>{model.description}</Text>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  // A switch puts itself at the top of a row unless told.
  switch: { alignSelf: "center" },
  head: { flexDirection: "row", alignItems: "center", gap: space.lg },
  headText: { flex: 1, gap: 2 },
  maker: { fontFamily: font.medium, fontSize: 13, lineHeight: 18 },
  name: { fontFamily: font.semibold, fontSize: 20, lineHeight: 26 },
  id: { fontFamily: "Menlo", fontSize: 12, lineHeight: 17 },
  access: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    minHeight: 56,
    marginTop: space.xl,
    paddingHorizontal: space.lg,
    borderRadius: 12,
  },
  accessLabel: { flex: 1, fontFamily: font.medium, fontSize: 16 },
  stats: { marginTop: space.md, gap: space.sm },
  pair: { flexDirection: "row", gap: space.sm },
  stat: { flex: 1, alignItems: "center", gap: space.sm, borderRadius: 12, paddingHorizontal: space.md, paddingVertical: space.lg },
  statLabel: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  statMark: { height: 24, justifyContent: "center" },
  statCaption: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  glyphs: { flexDirection: "row", gap: 6 },
  glyph: { width: 24, height: 24, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  strike: { position: "absolute", width: 16, height: 1, transform: [{ rotate: "-45deg" }] },
  meter: { flexDirection: "row", gap: 3 },
  unlit: { opacity: 0.14 },
  facts: { marginTop: space.xl, borderRadius: 12, borderWidth: 1 },
  fact: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    minHeight: 44,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  factLabel: { fontFamily: font.regular, fontSize: 15 },
  factValue: { flexShrink: 1, fontFamily: font.medium, fontSize: 15, fontVariant: ["tabular-nums"], textAlign: "right" },
  description: { marginTop: space.xl, fontFamily: font.regular, fontSize: 15, lineHeight: 22 },
});
