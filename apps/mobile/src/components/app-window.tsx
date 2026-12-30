import { memo, useEffect, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { dotMoments, FIELD, type DotPath } from "@/lib/app-dots";
import { font, radius, space, useTheme, type Theme } from "@/lib/theme";

// An app's window, the same on the Apps screen and in a mate's chat (the
// web's components/mates/app-chat-preview.tsx). It always shows the app: its
// picture once there is one, and until then a page being laid out on the
// dot field, which moves only while work is under way. Everything that
// moves is an opacity or a scale, on the UI thread.

/** The colour `t` of the way from one hex to another. */
function mixHex(from: string, to: string, t: number): string {
  const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const end = channels(to);
  return `#${channels(from).map((x, i) => Math.round(x + (end[i] - x) * t).toString(16).padStart(2, "0")).join("")}`;
}

export type WindowState = "making" | "stopped" | "still";

/** The pieces of a page, in the order they land, as percentages of the window. Solid, so no dots show through. */
const PIECES: { id: string; x: number; y: number; w: number; h: number; ink: "strong" | "soft" | "faint" | "action" | "card" }[] = [
  { id: "logo", x: 8, y: 9, w: 9, h: 5, ink: "strong" },
  { id: "link-1", x: 70, y: 9.75, w: 9, h: 3.5, ink: "faint" },
  { id: "link-2", x: 83, y: 9.75, w: 9, h: 3.5, ink: "faint" },
  { id: "title", x: 8, y: 26, w: 50, h: 9, ink: "strong" },
  { id: "line", x: 8, y: 40, w: 36, h: 4, ink: "soft" },
  { id: "button", x: 8, y: 50, w: 17, h: 9.5, ink: "action" },
  { id: "card-1", x: 8, y: 68, w: 26.5, h: 32, ink: "card" },
  { id: "card-2", x: 36.75, y: 68, w: 26.5, h: 32, ink: "card" },
  { id: "card-3", x: 65.5, y: 68, w: 26.5, h: 32, ink: "card" },
];

const LOOP_MS = 7000;
/** How long one moment of the dots takes to fade into the next. */
const DRIFT_MS = 5000;

function pieceInk(ink: (typeof PIECES)[number]["ink"], theme: Theme, making: boolean): string {
  switch (ink) {
    case "strong":
      return mixHex(theme.background, theme.ink, 0.35);
    case "soft":
      return mixHex(theme.background, theme.ink, 0.15);
    case "faint":
      return mixHex(theme.background, theme.ink, 0.12);
    case "action":
      // Grey at rest, as the web's grayscale makes it.
      return making ? theme.link : mixHex(theme.background, theme.ink, 0.6);
    case "card":
      return theme.mutedPressed;
  }
}

/** A clock from 0 to `to` over `ms`, again and again while it is running. */
function useLoop(running: boolean, to: number, ms: number): SharedValue<number> {
  const clock = useSharedValue(0);
  useEffect(() => {
    if (!running) return;
    clock.set(0);
    clock.set(withRepeat(withTiming(to, { duration: ms, easing: Easing.linear }), -1));
    return () => cancelAnimation(clock);
  }, [running, to, ms, clock]);
  return clock;
}

function Piece({ index, clock, moving, color }: { index: number; clock: SharedValue<number>; moving: boolean; color: string }) {
  const { id, x, y, w, h } = PIECES[index];
  const lands = 0.05 + index * 0.055;
  const drawn = useAnimatedStyle(() => {
    if (!moving) return { opacity: 1, transform: [{ scaleX: 1 }] };
    const at = clock.get();
    const easeOut = (t: number) => {
      const k = Math.min(1, Math.max(0, t));
      return 1 - (1 - k) * (1 - k);
    };
    const landed = easeOut((at - lands) / 0.06);
    return { opacity: at > 0.92 ? 1 - easeOut((at - 0.92) / 0.08) : landed, transform: [{ scaleX: 0.3 + 0.7 * landed }] };
  });
  return (
    <Animated.View
      style={[
        styles.piece,
        id.startsWith("card") ? styles.pieceCard : styles.pieceRound,
        { left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%`, backgroundColor: color },
        drawn,
      ]}
    />
  );
}

/** A page laid out piece by piece, over and over while it is being made. */
function PageDrawing({ making, moving }: { making: boolean; moving: boolean }) {
  const theme = useTheme();
  const clock = useLoop(moving, 1, LOOP_MS);
  return (
    <View style={[StyleSheet.absoluteFill, !making && styles.faded]}>
      {PIECES.map(({ id, ink }, i) => (
        <Piece key={id} index={i} clock={clock} moving={moving} color={pieceInk(ink, theme, making)} />
      ))}
    </View>
  );
}

const Dots = memo(function Dots({ paths, ink }: { paths: DotPath[]; ink: string }) {
  return (
    <Svg width="100%" height="100%" viewBox={`0 0 ${FIELD.width} ${FIELD.height}`} preserveAspectRatio="xMidYMid slice">
      <Defs>
        <LinearGradient id="fade" gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={0} y2={FIELD.height}>
          <Stop offset={0} stopColor={ink} stopOpacity={1} />
          <Stop offset={1} stopColor={ink} stopOpacity={0.25} />
        </LinearGradient>
      </Defs>
      {paths.map(({ d, opacity }, i) => (
        <Path key={i} d={d} fill="url(#fade)" fillOpacity={opacity} />
      ))}
    </Svg>
  );
});

/** One moment of the dots: solid at its own time, gone by its neighbours'. */
function Moment({ paths, index, count, clock, ink }: { paths: DotPath[]; index: number; count: number; clock: SharedValue<number>; ink: string }) {
  const shown = useAnimatedStyle(() => {
    const apart = Math.abs(clock.get() - index);
    return { opacity: Math.max(0, 1 - Math.min(apart, count - apart)) };
  });
  return (
    <Animated.View style={[StyleSheet.absoluteFill, shown]}>
      <Dots paths={paths} ink={ink} />
    </Animated.View>
  );
}

function DotField({ moving }: { moving: boolean }) {
  const theme = useTheme();
  const [moments] = useState(dotMoments);
  const clock = useLoop(moving, moments.length, moments.length * DRIFT_MS);
  return (
    <View style={[StyleSheet.absoluteFill, styles.faded]}>
      {moving ? (
        moments.map((paths, i) => <Moment key={i} paths={paths} index={i} count={moments.length} clock={clock} ink={theme.ink} />)
      ) : (
        <Dots paths={moments[0]} ink={theme.ink} />
      )}
    </View>
  );
}

export function AppWindow({
  title,
  coverUrl,
  state,
}: {
  /** The app's address once it is published, else its name. */
  title: string;
  coverUrl: string | null;
  state: WindowState;
}) {
  const theme = useTheme();
  const still = useReducedMotion();
  // The address of a picture that would not load; a new version has a new one.
  const [broken, setBroken] = useState<string | null>(null);
  const cover = coverUrl !== broken ? coverUrl : null;
  const making = state === "making";
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.window, { backgroundColor: theme.background, borderColor: theme.ringFocus }]}>
      <View style={[styles.bar, { borderBottomColor: theme.ringFocus }]}>
        <View style={styles.lights}>
          {[0, 1, 2].map((i) => (
            <View key={i} style={[styles.light, { backgroundColor: theme.ringFocus }]} />
          ))}
        </View>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.address, { color: theme.inkSoft }]}>
          {title}
        </Text>
        <View style={styles.lights} />
      </View>
      <View style={styles.page}>
        {cover ? (
          <Image
            source={{ uri: cover }}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
            onError={() => setBroken(cover)}
            style={styles.cover}
          />
        ) : (
          <>
            {making ? <DotField moving={!still} /> : null}
            <PageDrawing making={making} moving={making && !still} />
          </>
        )}
      </View>
    </View>
  );
}

/** The space an app's card takes while it loads. */
export function AppGhost() {
  const theme = useTheme();
  return (
    <View accessibilityElementsHidden style={[appCardFrame.card, { backgroundColor: theme.muted }]}>
      <View style={[styles.window, styles.ghostWindow, { backgroundColor: theme.background }]}>
        <View style={[styles.bar, styles.ghostBar]} />
        <View style={styles.page} />
      </View>
      <View style={appCardFrame.foot}>
        <View style={appCardFrame.text}>
          <View style={[styles.ghostName, { backgroundColor: theme.mutedPressed }]} />
          <View style={[styles.ghostStanding, { backgroundColor: theme.mutedPressed }]} />
        </View>
      </View>
    </View>
  );
}

/** The card round the window, and the line of words under it. */
export const appCardFrame = StyleSheet.create({
  card: { borderRadius: 20, padding: 6 },
  foot: { flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: 10, paddingTop: 10, paddingBottom: space.sm },
  text: { flex: 1, gap: 2 },
});

const styles = StyleSheet.create({
  window: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  bar: {
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  // As wide on both sides, so the address sits in the middle.
  lights: { width: 26, flexDirection: "row", gap: 4 },
  light: { width: 6, height: 6, borderRadius: 3 },
  address: { flex: 1, textAlign: "center", fontFamily: font.regular, fontSize: 11, lineHeight: 16 },
  page: { width: "100%", aspectRatio: 1200 / 630, overflow: "hidden" },
  cover: { width: "100%", height: "100%" },
  faded: { opacity: 0.4 },
  piece: { position: "absolute", transformOrigin: "left" },
  pieceRound: { borderRadius: radius.pill },
  pieceCard: { borderTopLeftRadius: 6, borderTopRightRadius: 6 },
  ghostWindow: { borderColor: "transparent" },
  ghostBar: { borderBottomColor: "transparent" },
  // Bars inside the lines they stand for: 21 and 18 tall with their margins.
  ghostName: { width: "45%", height: 13, borderRadius: 6.5, marginVertical: 4 },
  ghostStanding: { width: "25%", height: 10, borderRadius: 5, marginVertical: 4 },
});
