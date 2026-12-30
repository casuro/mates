import { useState } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { usePaginatedQuery, useQuery } from "convex/react";
import { ActivityTerrain, ActivityTerrainGhost } from "@/components/usage/activity-terrain";
import { AutoSavings } from "@/components/usage/auto-savings";
import { CallGhosts, CallRow } from "@/components/usage/call-row";
import { UsageCard, UsageCardGhost } from "@/components/usage/usage-card";
import { api } from "@/lib/convex";
import { useAccount } from "@/lib/session";
import { font, space, useTheme } from "@/lib/theme";
import { formatCredits } from "@/lib/usage";

// What the person looking has used, as the web's Settings > Usage says it
// (apps/web/src/app/settings/usage/my-usage.tsx): how much of this billing
// period's credits, what Auto saved, their last ninety days, and every call.

const DAY = 24 * 60 * 60 * 1000;
/** The days the ledger's timeline holds, and so the terrain and the list. */
const DAYS = 90;
const PAGE = 30;

const shortDay = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** What the person has used of what they may draw on in the billing period. */
function Used() {
  const theme = useTheme();
  const account = useAccount();
  // Each member has a wallet of their own.
  const wallets = useQuery(api.billing.creditOps.wallets, { organizationId: account._id });
  if (wallets === undefined) return <UsageCardGhost />;
  const own = wallets?.wallets.find((wallet) => wallet.isYou);
  if (!own) return null;
  const allowance = own.available === null ? null : own.used + Math.max(0, own.available);
  const period = wallets?.period;
  return (
    <UsageCard
      label="Used this billing period"
      aside={
        period ? (
          <Text maxFontSizeMultiplier={1.6} style={[styles.period, { color: theme.inkSoft }]}>
            {shortDay(period.start)} - {shortDay(period.end)}
          </Text>
        ) : null
      }
      figure={allowance === null ? formatCredits(own.used) : `${own.percentUsed}%`}
      detail={allowance === null ? "credits, with no cap" : `${formatCredits(own.used)} of ${formatCredits(allowance)} credits`}
      share={allowance === null ? null : own.percentUsed}
      color={own.percentUsed >= 90 ? theme.danger : own.percentUsed >= 70 ? theme.warning : theme.ink}
    />
  );
}

function Activity() {
  const account = useAccount();
  const timeline = useQuery(api.billing.usage.timeline, { organizationId: account._id, mine: true });
  if (timeline === undefined) return <ActivityTerrainGhost />;
  const last = timeline?.days[timeline.days.length - 1];
  if (!timeline || !last) return null;
  return (
    <ActivityTerrain
      data={timeline.days.map((day) => Object.values(day.kinds).reduce((sum, credits) => sum + credits, 0))}
      endDate={new Date(last.day).toISOString().slice(0, 10)}
    />
  );
}

function Head() {
  const theme = useTheme();
  return (
    <View style={styles.head}>
      <Used />
      <AutoSavings />
      <View style={styles.activity}>
        <Activity />
      </View>
      <Text accessibilityRole="header" style={[styles.heading, { color: theme.inkFaint }]}>
        Every call
      </Text>
    </View>
  );
}

export default function Usage() {
  const theme = useTheme();
  const account = useAccount();
  // The days end with today, cut at midnight UTC as the ledger's are. Fixed
  // while the page is open, so the list's query keeps one address.
  const [endAt] = useState(() => (Math.floor(Date.now() / DAY) + 1) * DAY);
  const calls = usePaginatedQuery(
    api.billing.usage.events,
    { organizationId: account._id, mine: true, startAt: endAt - DAYS * DAY, endAt },
    { initialNumItems: PAGE },
  );
  const more = calls.status === "LoadingMore" || calls.status === "CanLoadMore";

  return (
    <FlatList
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.page}
      data={calls.results}
      keyExtractor={(call) => call.id}
      renderItem={({ item, index }) => (
        <CallRow call={item} first={index === 0} last={!more && index === calls.results.length - 1} />
      )}
      ListHeaderComponent={<Head />}
      ListEmptyComponent={
        calls.status === "Exhausted" ? (
          <Text style={[styles.empty, { color: theme.inkSoft }]}>Nothing in these days</Text>
        ) : (
          <CallGhosts count={6} />
        )
      }
      ListFooterComponent={more && calls.results.length > 0 ? <CallGhosts count={2} joined /> : undefined}
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (calls.status === "CanLoadMore") calls.loadMore(PAGE);
      }}
    />
  );
}

const styles = StyleSheet.create({
  page: { padding: space.page, paddingBottom: space.xxl },
  head: { gap: space.md },
  period: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, fontVariant: ["tabular-nums"] },
  activity: { marginTop: space.md },
  heading: { fontFamily: font.regular, fontSize: 13, marginTop: space.md, marginBottom: space.sm, paddingHorizontal: space.xs },
  empty: { fontFamily: font.regular, fontSize: 15, textAlign: "center", paddingVertical: 48 },
});
