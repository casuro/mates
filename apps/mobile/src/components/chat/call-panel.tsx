import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { MicrophoneIcon } from "phosphor-react-native/src/icons/Microphone";
import { MicrophoneSlashIcon } from "phosphor-react-native/src/icons/MicrophoneSlash";
import { PhoneDisconnectIcon } from "phosphor-react-native/src/icons/PhoneDisconnect";
import Animated, {
  useAnimatedStyle,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import type { Voice } from "@/lib/mate-chat";
import { font, space, useTheme } from "@/lib/theme";

// A voice call where the prompt area was (composer.tsx): what is being said,
// the owner on the right and the voice on the left, and under it Mute, the
// sound of the call, and End call. All of it lies on the frame itself, with
// no box inside.

// Each bar has a pace and a reach of its own, so together they never march.
const BARS = [
  { pace: 9.1, from: 0.4, reach: 0.6 },
  { pace: 11.7, from: 2.1, reach: 0.85 },
  { pace: 8.3, from: 4.4, reach: 1 },
  { pace: 12.9, from: 1.2, reach: 0.8 },
  { pace: 10.3, from: 3.3, reach: 0.55 },
];
const REST = 7; // a bar in silence is a dot
const RISE = 33;

function Bar({ bar, loud, time, color }: { bar: (typeof BARS)[number]; loud: SharedValue<number>; time: SharedValue<number>; color: string }) {
  const height = useAnimatedStyle(() => {
    const bounce = 0.3 + 0.7 * Math.sin(time.value * bar.pace + bar.from) ** 2;
    return { height: REST + RISE * loud.value * bar.reach * bounce };
  });
  return <Animated.View style={[styles.bar, { backgroundColor: color }, height]} />;
}

/** The sound of the call, whoever is talking: dots in silence, and bars that jump with the voice. */
function Wave({ voice }: { voice: Voice }) {
  const theme = useTheme();
  const { state, levels } = voice;
  const still = useReducedMotion();
  const heard = useSharedValue(0);
  const loud = useSharedValue(0);
  const time = useSharedValue(0);
  useFrameCallback(({ timeSincePreviousFrame }) => {
    const passed = Math.min(0.1, (timeSincePreviousFrame ?? 0) / 1000);
    if (!still) time.value += passed;
    // Up fast, down slowly.
    loud.value += (heard.value - loud.value) * (1 - Math.exp(-passed * (heard.value > loud.value ? 28 : 8)));
  });
  useEffect(() => {
    if (state !== "on") return;
    const timer = setInterval(() => heard.set(Math.min(1, Math.max(...levels()))), 60);
    return () => clearInterval(timer);
  }, [state, levels, heard]);
  return (
    <View accessibilityElementsHidden style={styles.wave}>
      {BARS.map((bar) => (
        <Bar key={bar.pace} bar={bar} loud={loud} time={time} color={state === "on" ? theme.ink : theme.inkFaint} />
      ))}
    </View>
  );
}

/** Mute, the wave and End call, in the message box's place. */
export function CallControls({ voice }: { voice: Voice }) {
  const theme = useTheme();
  const on = voice.state === "on";
  return (
    <View style={styles.controls}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={voice.muted ? "Unmute" : "Mute"}
        accessibilityState={{ disabled: !on, selected: voice.muted }}
        disabled={!on}
        hitSlop={8}
        onPress={voice.mute}
        style={({ pressed }) => [
          styles.round,
          { backgroundColor: voice.muted ? theme.ink : pressed ? theme.mutedPressed : theme.background },
          !on && styles.dim,
        ]}>
        {voice.muted ? (
          <MicrophoneSlashIcon size={22} color={theme.onInk} weight="fill" />
        ) : (
          <MicrophoneIcon size={22} color={theme.ink} />
        )}
      </Pressable>
      <Wave voice={voice} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="End call"
        hitSlop={8}
        onPress={voice.toggle}
        style={({ pressed }) => [styles.round, { backgroundColor: theme.danger }, pressed && styles.pressed]}>
        <PhoneDisconnectIcon size={22} color={theme.onInk} weight="fill" />
      </Pressable>
    </View>
  );
}

const FADE = 24;

/** What is said in the call, newest at the bottom; what was said before scrolls away under a fade. */
export function CallLines({ voice }: { voice: Voice }) {
  const theme = useTheme();
  const { height } = useWindowDimensions();
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
  const [above, setAbove] = useState(false);
  if (!voice.lines.length) {
    return (
      <View style={styles.waiting}>
        <Text style={[styles.line, { color: theme.inkSoft }]}>{voice.state === "connecting" ? "Connecting" : "Listening"}</Text>
      </View>
    );
  }
  return (
    <View style={styles.said}>
      <ScrollView
        ref={list}
        style={[styles.scroll, { maxHeight: Math.min(240, Math.max(128, height * 0.27)) }]}
        contentContainerStyle={styles.lines}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
          atEnd.current = contentOffset.y >= contentSize.height - layoutMeasurement.height - FADE;
          setAbove(contentOffset.y > 2);
        }}
        onContentSizeChange={() => {
          if (atEnd.current) list.current?.scrollToEnd({ animated: false });
        }}>
        {voice.lines.map((line, i) => (
          <Text key={i} style={[styles.line, line.who === "you" ? [styles.you, { color: theme.ink }] : [styles.voice, { color: theme.inkSoft }]]}>
            {line.text}
          </Text>
        ))}
      </ScrollView>
      {above ? (
        <Svg pointerEvents="none" width="100%" height={FADE} style={styles.fade}>
          <Defs>
            <LinearGradient id="call-fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={theme.muted} stopOpacity={1} />
              <Stop offset="1" stopColor={theme.muted} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height={FADE} fill="url(#call-fade)" />
        </Svg>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  controls: { flexDirection: "row", alignItems: "center", gap: space.lg, padding: space.sm },
  round: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center" },
  dim: { opacity: 0.4 },
  pressed: { opacity: 0.8 },
  wave: { flex: 1, height: 40, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  bar: { width: 7, borderRadius: 3.5 },
  waiting: { alignItems: "center", paddingTop: space.lg, paddingBottom: space.xs },
  // The frame's corner, 4 in: the fade and the lines keep to it.
  said: { borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: "hidden" },
  scroll: { flexGrow: 0 },
  lines: { gap: space.md, paddingHorizontal: space.md, paddingTop: space.md, paddingBottom: space.sm },
  line: { maxWidth: "88%", fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  you: { alignSelf: "flex-end", textAlign: "right" },
  voice: { alignSelf: "flex-start" },
  fade: { position: "absolute", top: 0, left: 0 },
});
