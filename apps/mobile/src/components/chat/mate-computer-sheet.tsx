import { useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// One icon at a time; the types for these paths come from tsconfig.json.
import { ArrowClockwiseIcon } from "phosphor-react-native/src/icons/ArrowClockwise";
import { BrowserIcon } from "phosphor-react-native/src/icons/Browser";
import { DesktopIcon } from "phosphor-react-native/src/icons/Desktop";
import { FolderSimpleIcon } from "phosphor-react-native/src/icons/FolderSimple";
import { TerminalWindowIcon } from "phosphor-react-native/src/icons/TerminalWindow";
import { XIcon } from "phosphor-react-native/src/icons/X";
import { StreamView, useStream } from "@/components/chat/mate-computer-stream";
import { Glass } from "@/components/glass";
import type { ComputerApp } from "@/lib/mate-computer";
import { font, radius, space, useTheme } from "@/lib/theme";

// A mate's computer, big: its live screen, what it is using and the step it
// is on. To look at only; two fingers bring the picture closer.

const APP_ICONS = { Browser: BrowserIcon, Terminal: TerminalWindowIcon, Files: FolderSimpleIcon } as const;
/** The screen's own shape (apps/agents/flue/src/sandboxes/browser.ts VIEW_WIDTH, VIEW_HEIGHT). */
const SHAPE = 1280 / 800;

type Computer = { streamUrl: string; app?: ComputerApp };

export function ComputerSheetBody({
  name,
  open,
  computer,
  status,
  onClose,
}: {
  name: string;
  open: boolean;
  /** Null once the mate has finished; what was last on stays up. */
  computer: Computer | null;
  status: string;
  onClose(): void;
}) {
  // What was last on, kept from before the sheet opened to after it closes.
  const [last, setLast] = useState(computer);
  if (computer && (computer.streamUrl !== last?.streamUrl || computer.app !== last.app)) setLast(computer);
  return (
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      {last ? <Body name={name} open={open} computer={last} over={computer === null} status={status} onClose={onClose} /> : null}
    </Modal>
  );
}

function Body({
  name,
  open,
  computer,
  over,
  status,
  onClose,
}: {
  name: string;
  open: boolean;
  computer: Computer;
  over: boolean;
  status: string;
  onClose(): void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  // Sliding away it lets go of the connection, which the small picture takes up.
  const { stream, send } = useStream(computer.streamUrl, over || !open);
  const { phase } = stream;
  const width = window.width - 2 * space.page;
  const size = { width, height: Math.round(width / SHAPE) };
  const Icon = computer.app ? APP_ICONS[computer.app] : DesktopIcon;
  const live = phase === "live";
  return (
    <View style={[styles.sheet, { backgroundColor: theme.background, paddingBottom: Math.max(insets.bottom, space.lg) }]}>
      <View style={styles.head}>
        <Text accessibilityRole="header" numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.title, { color: theme.ink }]}>
          {name}&apos;s computer
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.close}>
          <Glass interactive style={styles.closeGlass}>
            <XIcon size={18} color={theme.ink} weight="bold" />
          </Glass>
        </Pressable>
      </View>

      <View style={styles.middle}>
        <View style={[styles.frame, size, { backgroundColor: theme.muted }]}>
          <View style={styles.wait}>
            {phase === "dropped" ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Reconnect" onPress={() => send("again")} style={styles.again}>
                <ArrowClockwiseIcon size={24} color={theme.inkSoft} />
              </Pressable>
            ) : phase === "gone" ? (
              <DesktopIcon size={36} color={theme.inkFaint} />
            ) : live || phase === "ended" ? null : (
              <ActivityIndicator color={theme.inkFaint} />
            )}
          </View>
          <ScrollView
            accessible={live || phase === "ended"}
            accessibilityRole="image"
            accessibilityLabel={live ? `${name}'s screen, live` : `${name}'s screen`}
            pointerEvents={live || phase === "ended" ? "auto" : "none"}
            minimumZoomScale={1}
            maximumZoomScale={4}
            alwaysBounceVertical={false}
            alwaysBounceHorizontal={false}
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
            style={StyleSheet.absoluteFill}
            contentContainerStyle={size}>
            <StreamView streamUrl={computer.streamUrl} stream={stream} send={send} />
          </ScrollView>
          {/* Over the picture, so its corners and edge stay clean. */}
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.edge, { borderColor: theme.hairline }]} />
        </View>
      </View>

      <View style={styles.row}>
        <View style={[styles.tile, { backgroundColor: theme.muted }]}>
          <Icon size={22} color={theme.ink} />
        </View>
        <View style={styles.rowText}>
          <Text numberOfLines={2} style={[styles.using, { color: theme.inkSoft }]}>
            {name} {over ? "was" : "is"} using{" "}
            <Text style={[styles.app, { color: theme.ink }]}>{computer.app ?? "the computer"}</Text>
          </Text>
          {over ? null : (
            <Text numberOfLines={1} style={[styles.step, { color: theme.inkSoft }]}>
              {status}
            </Text>
          )}
        </View>
      </View>

      <View accessible accessibilityLiveRegion="polite" style={styles.state}>
        <View style={[styles.dot, { backgroundColor: live ? theme.positive : theme.inkFaint }]} />
        <Text style={[styles.stateText, { color: live ? theme.ink : theme.inkSoft }]}>
          {over ? "No longer live" : live ? "Live" : phase === "dropped" ? "Disconnected" : "Connecting"}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  head: { height: 76, justifyContent: "center" },
  title: { fontFamily: font.semibold, fontSize: 17, textAlign: "center", marginHorizontal: 76 },
  close: { position: "absolute", left: space.page, top: 16 },
  closeGlass: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  middle: { flex: 1, alignItems: "center", justifyContent: "center" },
  frame: { borderRadius: radius.md, borderCurve: "continuous", overflow: "hidden" },
  edge: { borderRadius: radius.md, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth },
  wait: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  again: { width: 56, height: 56, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 48, paddingHorizontal: space.page },
  tile: { width: 44, height: 44, borderRadius: 12, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  rowText: { flex: 1, gap: 2 },
  using: { fontFamily: font.regular, fontSize: 17, lineHeight: 23 },
  app: { fontFamily: font.medium },
  step: { fontFamily: font.regular, fontSize: 14, lineHeight: 19 },
  state: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.sm, marginTop: space.xxl, marginBottom: space.lg },
  dot: { width: 8, height: 8, borderRadius: 4 },
  stateText: { fontFamily: font.medium, fontSize: 16 },
});
