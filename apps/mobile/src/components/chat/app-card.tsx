import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { useMutation, useQueries, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { GithubLogoIcon } from "phosphor-react-native/src/icons/GithubLogo";
import Animated, { cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { appCardStatus, type Tone } from "../../../../web/src/lib/mate-chat/app-cards";
import { CardButton, openOutside, problem } from "./app-card-button";
import { KeyField } from "./app-card-key";
import { appCardFrame, AppGhost, AppWindow } from "@/components/app-window";
import { api, type Id } from "@/lib/convex";
import { env } from "@/lib/env";
import { font, radius, space, useTheme, type Theme } from "@/lib/theme";

// An app in a mate's chat, live, where the mate worked on it: the web's
// card (apps/web/src/components/mates/app-chat-card.tsx).
// What it looks like, how it is coming along and the way in. The app itself
// opens in the browser.

type Card = NonNullable<FunctionReturnType<typeof api.microApps.forMates.card>>;

/** The card's data: undefined while it loads, null when there is nothing to show. */
function useCard(appId: Id<"microApps">): Card | null | undefined {
  // useQueries hands a server's refusal back as a value, where useQuery
  // would throw it and take the whole chat down.
  const queries = useMemo(() => ({ card: { query: api.microApps.forMates.card, args: { appId } } }), [appId]);
  const card = useQueries(queries).card as Card | null | undefined | Error;
  return card instanceof Error ? null : card;
}

function toneColor(tone: Tone, theme: Theme): string {
  return { busy: theme.link, good: theme.positive, bad: theme.danger, quiet: theme.inkFaint }[tone];
}

/** The dot beside the words, beating while something is under way. */
function StatusDot({ tone }: { tone: Tone }) {
  const theme = useTheme();
  const still = useReducedMotion();
  const beating = tone === "busy" && !still;
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (!beating) return;
    opacity.set(withRepeat(withTiming(0.4, { duration: 1000 }), -1, true));
    return () => {
      cancelAnimation(opacity);
      opacity.set(1);
    };
  }, [beating, opacity]);
  const beat = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return <Animated.View style={[styles.dot, { backgroundColor: toneColor(tone, theme) }, beat]} />;
}

/** Setting the app up failed: another try, from here. What was asked for is kept and is built once it works. */
function RetrySetup({ appId }: { appId: Id<"microApps"> }) {
  const retry = useMutation(api.microApps.apps.retrySetup);
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    try {
      await retry({ appId });
    } catch (error) {
      Alert.alert("Not started", problem(error, "Could not retry."));
    } finally {
      setBusy(false);
    }
  };
  return <CardButton label={busy ? "Trying…" : "Try again"} disabled={busy} onPress={() => void again()} />;
}

/** The mate was asked to connect GitHub: that happens on the app's page. Once connected, the way to the repository. */
function GitHubButton({ appId }: { appId: Id<"microApps"> }) {
  const theme = useTheme();
  const github = useQuery(api.microApps.github.forApp, { appId });
  if (!github?.configured) return null;
  const { repo } = github;
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => openOutside(repo?.htmlUrl ?? `${env.appUrl}/apps/${appId}`)}
      style={({ pressed }) => [styles.github, { backgroundColor: theme.background }, pressed && styles.pressed]}>
      <GithubLogoIcon size={18} color={theme.ink} weight="fill" />
      <Text style={[styles.githubLabel, { color: theme.ink }]}>{repo ? "GitHub" : "Connect GitHub"}</Text>
    </Pressable>
  );
}

/** An app in a mate's chat, live, where the mate worked on it. */
export function AppCard({
  appId: id,
  github,
  onTyping,
}: {
  appId: string;
  github?: boolean;
  /** A key is about to be typed here, with the keyboard up: bring the card's end into view. */
  onTyping?(): void;
}): ReactNode {
  const appId = id as Id<"microApps">;
  const theme = useTheme();
  const app = useCard(appId);
  // Its room is held while it loads, so the thread does not move when it arrives.
  if (app === undefined) {
    return (
      <View style={styles.width}>
        <AppGhost />
      </View>
    );
  }
  // Deleted since, or no longer the owner's: the words around it still stand.
  if (!app) return null;

  const { words, tone } = appCardStatus(app);
  const page = `${env.appUrl}/apps/${appId}`;
  const live = app.url && app.status === "live" ? app.url : null;
  const failedSetup = Boolean(app.setupError) && !app.built && tone === "bad" && !app.takenDown;
  return (
    <View style={[appCardFrame.card, styles.width, { backgroundColor: theme.muted }]}>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Open ${app.name}`}
        accessibilityHint="Opens in your browser"
        onPress={() => openOutside(page)}
        style={({ pressed }) => pressed && styles.pressed}>
        <AppWindow
          title={live?.replace(/^https?:\/\//, "") ?? app.name}
          coverUrl={app.coverUrl}
          state={tone === "busy" ? "making" : tone === "bad" ? "stopped" : "still"}
        />
      </Pressable>
      <View style={appCardFrame.foot}>
        <View accessible accessibilityLiveRegion="polite" style={appCardFrame.text}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
            {app.name}
          </Text>
          <View style={styles.standing}>
            <StatusDot tone={tone} />
            <Text numberOfLines={2} style={[styles.status, { color: theme.inkSoft }]}>
              {words}
            </Text>
          </View>
        </View>
        {failedSetup ? <RetrySetup appId={appId} /> : null}
        {live ? (
          <CardButton label="Open" role="link" onPress={() => openOutside(live)} />
        ) : app.built ? (
          <CardButton label="Try it" role="link" onPress={() => openOutside(page)} />
        ) : null}
      </View>
      {app.missingKeys.length > 0 || github ? (
        <View style={styles.asks}>
          {app.missingKeys.map((missing) => (
            <KeyField key={missing.name} appId={appId} missing={missing} onTyping={onTyping} />
          ))}
          {github ? <GitHubButton appId={appId} /> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  width: { width: "100%", maxWidth: 440 },
  name: { fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
  standing: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  status: { flexShrink: 1, fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  asks: { gap: space.md, paddingHorizontal: 10, paddingTop: space.xs, paddingBottom: 10 },
  github: { minHeight: 44, flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: space.sm, borderRadius: radius.pill, paddingHorizontal: space.lg },
  githubLabel: { fontFamily: font.medium, fontSize: 14, lineHeight: 20 },
  pressed: { opacity: 0.85 },
});
