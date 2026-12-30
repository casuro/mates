import { memo, useState } from "react";
import { ActionSheetIOS, Image, Pressable, Share, StyleSheet, Text, View } from "react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { BrainIcon } from "phosphor-react-native/src/icons/Brain";
import { BrowsersIcon } from "phosphor-react-native/src/icons/Browsers";
import { CalendarCheckIcon } from "phosphor-react-native/src/icons/CalendarCheck";
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { CursorClickIcon } from "phosphor-react-native/src/icons/CursorClick";
import { FileTextIcon } from "phosphor-react-native/src/icons/FileText";
import { GlobeIcon } from "phosphor-react-native/src/icons/Globe";
import { KeyboardIcon } from "phosphor-react-native/src/icons/Keyboard";
import { MagnifyingGlassIcon } from "phosphor-react-native/src/icons/MagnifyingGlass";
import { TerminalIcon } from "phosphor-react-native/src/icons/Terminal";
import { UsersThreeIcon } from "phosphor-react-native/src/icons/UsersThree";
import { WrenchIcon } from "phosphor-react-native/src/icons/Wrench";
import { AppCard } from "./app-card";
import { Markdown } from "./markdown";
import { useAttachmentSource } from "@/lib/mate-conversation";
import { workSummary, type ThreadRow, type WorkStep } from "@/lib/thread-rows";
import { font, space, useTheme, type Theme } from "@/lib/theme";
import { threadWhen } from "@/lib/when";

// One row of the thread: what the owner said (the web chat's muted bubble,
// on the right),
// what the mate answered (plain text across the width, since its answers
// are long and hold tables and lists), a quiet line standing for the work
// in between, an app it worked on, the time an exchange began, or the Mac it was on.

/** The icon for a kind of step: what the mate was touching. */
function StepIcon({ step, color }: { step: WorkStep; color: string }) {
  const icon = { size: 15, color };
  if (step.kind === "thought") return <BrainIcon {...icon} />;
  const tool = step.tool;
  if (tool === "browser_open" || tool === "browser_back") return <GlobeIcon {...icon} />;
  if (tool === "browser_click" || tool === "browser_scroll") return <CursorClickIcon {...icon} />;
  if (tool === "browser_type" || tool === "browser_press") return <KeyboardIcon {...icon} />;
  if (tool.startsWith("browser_")) return <BrowsersIcon {...icon} />;
  if (tool === "bash") return <TerminalIcon {...icon} />;
  if (tool === "read" || tool === "write" || tool === "edit") return <FileTextIcon {...icon} />;
  if (tool === "grep" || tool === "glob" || /(^|_)(search|find|fetch)(_|$)/.test(tool)) return <MagnifyingGlassIcon {...icon} />;
  if (tool.endsWith("_routine") || tool.endsWith("_routines")) return <CalendarCheckIcon {...icon} />;
  return <WrenchIcon {...icon} />;
}

// A photo the owner sent. Once Flue has it, it is served through the web
// app's proxy (/api/flue/mates/<id>/attachments/<id>), which wants the
// session and the account like every other request there; until then it is
// the photo's own data, which needs neither.
function SentImage({ uri, theme }: { uri: string; theme: Theme }) {
  const source = useAttachmentSource(uri);
  return source ? (
    <Image source={source} style={[styles.image, { backgroundColor: theme.muted }]} />
  ) : (
    <View style={[styles.image, { backgroundColor: theme.muted }]} />
  );
}

function Step({ step, theme }: { step: WorkStep; theme: Theme }) {
  if (step.kind === "thought") {
    return (
      <View style={styles.thoughtRow}>
        <StepIcon step={step} color={theme.inkFaint} />
        <Text numberOfLines={8} style={[styles.thought, { color: theme.inkFaint }]}>
          {step.text.trim()}
        </Text>
      </View>
    );
  }
  const tone = step.state === "failed" ? theme.danger : theme.inkSoft;
  return (
    <View style={styles.step}>
      <StepIcon step={step} color={step.state === "failed" ? theme.danger : theme.inkFaint} />
      <Text style={[styles.stepLabel, { color: tone }]}>{step.label}</Text>
      {step.detail ? (
        <Text numberOfLines={1} style={[styles.stepDetail, { color: theme.inkFaint }]}>
          {step.detail}
        </Text>
      ) : null}
    </View>
  );
}

function Work({ row, theme }: { row: Extract<ThreadRow, { kind: "work" }>; theme: Theme }) {
  const [open, setOpen] = useState(false);
  const { label, detail, count } = workSummary(row.steps);
  const more = count > 1 ? `${count} steps` : "";
  const newest = [...row.steps].reverse().find((step) => step.kind === "tool") ?? row.steps[row.steps.length - 1];
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[label, detail, more].filter(Boolean).join(", ")}
        onPress={() => setOpen((was) => !was)}
        hitSlop={8}
        style={styles.workHead}>
        <StepIcon step={newest} color={theme.inkFaint} />
        <Text style={[styles.stepLabel, { color: theme.inkSoft }]}>{label}</Text>
        {detail ? (
          <Text numberOfLines={1} style={[styles.stepDetail, { color: theme.inkFaint }]}>
            {detail}
          </Text>
        ) : (
          <View style={styles.fill} />
        )}
        {more ? <Text style={[styles.count, { color: theme.inkFaint }]}>{more}</Text> : null}
        <CaretRightIcon size={12} color={theme.inkFaint} weight="bold" style={open ? styles.caretOpen : undefined} />
      </Pressable>
      {open ? (
        <View style={[styles.steps, { borderLeftColor: theme.hairline }]}>
          {row.steps.map((step) => (
            <Step key={step.id} step={step} theme={theme} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Helpers({ text, tone, theme }: { text: string; tone: "soft" | "danger"; theme: Theme }) {
  const ink = tone === "danger" ? theme.danger : theme.inkSoft;
  return (
    <View style={styles.workHead}>
      <UsersThreeIcon size={15} color={tone === "danger" ? theme.danger : theme.inkFaint} />
      <Text style={[styles.stepLabel, { color: ink }]}>{text}</Text>
    </View>
  );
}

export const ThreadRowView = memo(function ThreadRowView({
  row,
  onReport,
  onTyping,
}: {
  row: ThreadRow;
  /** Report a reply as objectionable (App Store guideline 1.2). */
  onReport?(text: string): void;
  /** A key is about to be typed into an app's card, with the keyboard up. */
  onTyping?(): void;
}) {
  const theme = useTheme();
  switch (row.kind) {
    case "time":
      return <Text style={[styles.time, { color: theme.inkFaint }]}>{threadWhen(row.at)}</Text>;
    case "on":
      return (
        <Text numberOfLines={1} style={[styles.on, { color: theme.inkFaint }, row.side === "user" && styles.onUser]}>
          On {row.device}
        </Text>
      );
    case "user":
      return (
        <View style={styles.userSide}>
          {row.images.map((uri) => (
            <SentImage key={uri} uri={uri} theme={theme} />
          ))}
          {row.text ? (
            <View style={[styles.bubble, { backgroundColor: theme.muted }]}>
              <Text selectable style={[styles.userText, { color: theme.ink }]}>
                {row.text}
              </Text>
            </View>
          ) : null}
        </View>
      );
    case "answer":
      // Held down, a reply can be copied or sent on (the system's sheet),
      // or reported to us.
      return (
        <Pressable
          accessibilityHint="Hold to copy, share or report"
          delayLongPress={350}
          onLongPress={() =>
            ActionSheetIOS.showActionSheetWithOptions(
              { options: ["Copy or share", "Report this reply", "Cancel"], destructiveButtonIndex: 1, cancelButtonIndex: 2 },
              (index) => {
                if (index === 0) void Share.share({ message: row.text });
                if (index === 1) onReport?.(row.text);
              },
            )
          }>
          <Markdown text={row.text} />
        </Pressable>
      );
    case "work":
      return <Work row={row} theme={theme} />;
    case "helper":
      return (
        <Helpers
          theme={theme}
          tone={row.state === "failed" ? "danger" : "soft"}
          text={
            row.state === "running"
              ? `${row.name}: working…`
              : row.state === "failed"
                ? `${row.name}: failed`
                : `${row.name}: done`
          }
        />
      );
    case "run": {
      const helpers = `${row.helpers} ${row.helpers === 1 ? "helper" : "helpers"}`;
      return <Helpers theme={theme} tone="soft" text={row.running ? `${helpers} researching…` : `Researched with ${helpers}`} />;
    }
    case "app":
      return <AppCard appId={row.appId} github={row.github} onTyping={onTyping} />;
  }
});

const styles = StyleSheet.create({
  time: { fontFamily: font.regular, fontSize: 13, textAlign: "center", paddingTop: space.sm },
  // Sits on the message it heads: most of the gap between rows is taken back.
  on: { fontFamily: font.regular, fontSize: 13, marginBottom: -space.sm },
  onUser: { textAlign: "right" },
  userSide: { alignItems: "flex-end", gap: space.sm },
  // rounded-xl, px-4, py-2.5: the web chat's bubble.
  bubble: { maxWidth: "84%", borderRadius: 12, paddingHorizontal: space.lg, paddingVertical: 10 },
  userText: { fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  image: { width: 200, height: 200, borderRadius: 18 },
  workHead: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 28 },
  fill: { flex: 1 },
  step: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 26 },
  stepLabel: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, flexShrink: 0 },
  stepDetail: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, flex: 1 },
  count: { fontFamily: font.regular, fontSize: 13, fontVariant: ["tabular-nums"] },
  caretOpen: { transform: [{ rotate: "90deg" }] },
  steps: { marginTop: space.xs, marginLeft: 7, paddingLeft: space.md, borderLeftWidth: 1, gap: 2 },
  thoughtRow: { flexDirection: "row", gap: space.sm, paddingVertical: 3 },
  thought: { flex: 1, fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
});
