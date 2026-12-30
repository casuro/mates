import { StyleSheet, Text, View } from "react-native";
import type { FunctionReturnType } from "convex/server";
import { ProviderLogo } from "@/components/provider-logo";
import type { api } from "@/lib/convex";
import { font, space, useTheme } from "@/lib/theme";
import { formatCredits } from "@/lib/usage";

// One call in the list under Usage: what it was for, when and on which
// model, and what it took. The rows make one rounded group between them.

export type UsageCall = FunctionReturnType<typeof api.billing.usage.events>["page"][number];

const RADIUS = 14;

const when = (ms: number) =>
  new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** The model without its maker in front. */
const shortModel = (model: string) => model.slice(model.indexOf("/") + 1);

function amount(call: UsageCall): string {
  if (call.credits !== null) return formatCredits(call.credits);
  if (call.status === "attempted") return "settling";
  return call.status === "failed" ? "failed" : "-";
}

export function CallRow({ call, first, last }: { call: UsageCall; first: boolean; last: boolean }) {
  const theme = useTheme();
  return (
    <View accessible style={[styles.row, { backgroundColor: theme.muted }, first && styles.first, last && styles.last]}>
      <ProviderLogo provider={call.vendor} size={20} />
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.site, { color: theme.ink }]}>
          {call.site}
          {call.subject ? <Text style={[styles.subject, { color: theme.inkSoft }]}>{`  ${call.subject}`}</Text> : null}
        </Text>
        <Text numberOfLines={1} style={[styles.detail, { color: theme.inkSoft }]}>
          {when(call.occurredAt)} · {shortModel(call.model)}
        </Text>
      </View>
      <Text style={[styles.credits, { color: call.credits === null ? theme.inkFaint : theme.ink }]}>{amount(call)}</Text>
    </View>
  );
}

/** Rows' room while the first calls, or the next ones, are on their way. */
export function CallGhosts({ count, joined = false }: { count: number; joined?: boolean }) {
  const theme = useTheme();
  return (
    <View accessible accessibilityLabel="Loading" style={[styles.last, !joined && styles.first, { backgroundColor: theme.muted }]}>
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={styles.row}>
          <View style={[styles.dot, { backgroundColor: theme.mutedPressed }]} />
          <View style={styles.text}>
            <View style={[styles.bar, { width: `${40 + ((i * 29) % 35)}%`, backgroundColor: theme.mutedPressed }]} />
            <View style={[styles.bar, styles.short, { backgroundColor: theme.mutedPressed }]} />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 58, paddingHorizontal: space.lg, paddingVertical: space.sm },
  first: { borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS },
  last: { borderBottomLeftRadius: RADIUS, borderBottomRightRadius: RADIUS },
  text: { flex: 1, gap: 2 },
  site: { fontFamily: font.medium, fontSize: 15, lineHeight: 20 },
  subject: { fontFamily: font.regular, fontSize: 14 },
  detail: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  credits: { fontFamily: font.medium, fontSize: 15, fontVariant: ["tabular-nums"] },
  dot: { width: 20, height: 20, borderRadius: 6 },
  bar: { height: 10, marginVertical: 3, borderRadius: 5 },
  short: { width: "35%" },
});
