import { useEffect, useState, type ReactNode } from "react";
import { Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
// One icon at a time; the types for these paths come from tsconfig.json.
import { ArrowUpIcon } from "phosphor-react-native/src/icons/ArrowUp";
import { CaretDownIcon } from "phosphor-react-native/src/icons/CaretDown";
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import { PlusIcon } from "phosphor-react-native/src/icons/Plus";
import { StopIcon } from "phosphor-react-native/src/icons/Stop";
import { WarningIcon } from "phosphor-react-native/src/icons/Warning";
import { XIcon } from "phosphor-react-native/src/icons/X";
import { EditionMark } from "@/components/edition-mark";
import { MateMascot } from "@/components/mate-mascot";
import { ProviderLogo } from "@/components/provider-logo";
import { CallControls, CallLines } from "@/components/chat/call-panel";
import { QueuedMessages } from "./queued-messages";
import { VoiceButton } from "@/components/chat/voice-button";
import { MAX_IMAGES, pickImages, type PickedImage } from "@/lib/attachments";
import type { Voice } from "@/lib/mate-chat";
import type { QueuedMessage } from "@/lib/use-message-queue";
import { font, radius, space, useTheme } from "@/lib/theme";

// The prompt area, as the web chat has it (Kokonut UI's AI Prompt,
// apps/web/src/components/kokonutui/ai-prompt.tsx): a muted frame whose top
// line is live while the mate works - what it is doing, for how long, and
// the way to stop it - and at rest says what Auto-mate is; inside it the
// white message box: photos to attach, the text, then a bar with the
// attach button, the model (tap to change it) and Send on the right. Send
// stays while the mate works: what is sent then waits above the box
// (queued-messages.tsx) until the mate has finished. Beside it is the voice
// call's button. During a call the call's controls lie in its place, under
// what is being said (call-panel.tsx), and a draft waits for its end. While
// the mate's computer can be watched, its picture stands at the left of the
// top line, a little over the frame's edge.

export function Notice({ tone, children }: { tone: "warning" | "danger"; children: ReactNode }) {
  const theme = useTheme();
  const ink = tone === "danger" ? theme.danger : theme.ink;
  return (
    <View
      accessibilityRole="alert"
      style={[styles.notice, { backgroundColor: tone === "danger" ? theme.muted : theme.warningFill }]}>
      <WarningIcon size={15} color={ink} weight="fill" style={styles.noticeIcon} />
      <Text style={[styles.noticeText, { color: ink }]}>{children}</Text>
    </View>
  );
}

type MateLook = { _id: string; name: string; shape?: string | null };

export function Composer({
  mate,
  model,
  working,
  disabled,
  voice,
  preview,
  queue,
  onSend,
  onStop,
  onPickModel,
}: {
  mate: MateLook;
  /** The model the mate runs on: its name, whose it is, and whether it is Auto-mate. */
  model: { name: string; provider: string; auto: boolean };
  /** What the mate is doing and for how long, while it works; null at rest. */
  working: { status: string; elapsed: string } | null;
  /** A send would be refused (out of credits). */
  disabled: boolean;
  /** Messages waiting for the mate to finish. */
  queue: { items: QueuedMessage[]; push: (id: string) => void; remove: (id: string) => void };
  /** The owner's call with the mate. */
  voice: Voice;
  /** The mate's computer, live and small (mate-computer.tsx), while there is one to watch. */
  preview?: ReactNode;
  onSend(text: string, images: PickedImage[]): void;
  onStop(): void;
  /** The owner tapped the model: open the list to choose from. */
  onPickModel(): void;
}) {
  const theme = useTheme();
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [images, setImages] = useState<PickedImage[]>([]);
  const [attachError, setAttachError] = useState(false);
  const ready = !disabled && (text.trim().length > 0 || images.length > 0);
  const send = () => {
    if (!ready) return;
    onSend(text.trim(), images);
    setText("");
    setImages([]);
  };
  const attach = async () => {
    setAttachError(false);
    try {
      const picked = await pickImages(MAX_IMAGES - images.length);
      if (picked.length) setImages((now) => [...now, ...picked].slice(0, MAX_IMAGES));
    } catch {
      setAttachError(true);
    }
  };
  const calling = voice.state !== "off";
  useEffect(() => {
    if (calling) Keyboard.dismiss();
  }, [calling]);
  // The text box is gone before it can say it lost focus.
  if (calling && focused) setFocused(false);
  const watching = Boolean(working && preview);
  const work = working ? (
    <View style={[styles.header, watching && styles.watching]} accessibilityLiveRegion="polite">
      {watching ? (
        <View style={styles.preview}>{preview}</View>
      ) : (
        // Wide eyes, alive but simple: the web's face for an agent mid-turn.
        <MateMascot id={mate._id} name={mate.name} shape={mate.shape} size={20} working />
      )}
      <Text numberOfLines={1} style={[styles.headerText, { color: theme.inkSoft }]}>
        {working.status}
      </Text>
      <Text style={[styles.elapsed, { color: theme.inkFaint }]}>{working.elapsed}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Stop this run"
        hitSlop={10}
        onPress={onStop}
        style={({ pressed }) => [styles.stop, pressed && { backgroundColor: theme.mutedPressed }]}>
        <StopIcon size={11} color={theme.ink} weight="fill" />
        <Text style={[styles.stopLabel, { color: theme.ink }]}>Stop</Text>
      </Pressable>
    </View>
  ) : null;
  const queued =
    queue.items.length > 0 && !calling ? (
      <QueuedMessages items={queue.items} disabled={disabled} onPush={queue.push} onRemove={queue.remove} />
    ) : null;
  const header = calling ? (
    <CallLines voice={voice} />
  ) : voice.problem ? (
    <View style={styles.header} accessibilityRole="alert">
      <Text style={[styles.headerText, { color: theme.danger }]}>{voice.problem}</Text>
    </View>
  ) : !work && model.auto ? (
    <View style={styles.header}>
      <EditionMark size={14} />
      <Text numberOfLines={1} style={[styles.headerText, styles.fill, { color: theme.inkSoft }]}>
        {model.name} picks the best model for each message
      </Text>
      <View style={styles.inUse}>
        <CheckIcon size={12} color={theme.inkFaint} weight="bold" />
        <Text style={[styles.inUseLabel, { color: theme.inkFaint }]}>In use</Text>
      </View>
    </View>
  ) : null;

  return (
    <View style={[(work || header || queued) && [styles.frame, { backgroundColor: theme.muted }], calling && styles.call, watching && styles.raised]}>
      {work}
      {header}
      {queued}
      <View
        style={[
          styles.box,
          // In a call the controls lie on the frame itself.
          calling
            ? styles.bare
            : { backgroundColor: theme.background, borderColor: focused ? theme.ringFocus : theme.ring },
        ]}>
        {calling ? (
          <CallControls voice={voice} />
        ) : (
          <>
            {images.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photos}>
                {images.map((image) => (
                  <View key={image.uri}>
                    <Image source={{ uri: image.uri }} style={[styles.photo, { backgroundColor: theme.muted }]} />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${image.filename}`}
                      hitSlop={8}
                      onPress={() => setImages((now) => now.filter((other) => other.uri !== image.uri))}
                      style={[styles.remove, { backgroundColor: theme.ink }]}>
                      <XIcon size={10} color={theme.onInk} weight="bold" />
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            ) : null}
            {attachError ? (
              <Text accessibilityRole="alert" style={[styles.attachError, { color: theme.danger }]}>
                That photo could not be attached. Try another.
              </Text>
            ) : null}
            <TextInput
              accessibilityLabel={`Message ${mate.name}`}
              multiline
              value={text}
              onChangeText={setText}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder={`Message ${mate.name}`}
              placeholderTextColor={theme.inkFaint}
              // Emptied by code it keeps its old height, so the empty box says its own: none, down to its least.
              style={[styles.input, { color: theme.ink }, text === "" && styles.inputEmpty]}
            />
            <View style={styles.bar}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Attach photos"
                accessibilityState={{ disabled: images.length >= MAX_IMAGES }}
                disabled={images.length >= MAX_IMAGES}
                hitSlop={6}
                onPress={() => void attach()}
                style={({ pressed }) => [
                  styles.attach,
                  { borderColor: theme.ring, backgroundColor: pressed ? theme.muted : "transparent" },
                  images.length >= MAX_IMAGES && styles.dim,
                ]}>
                <PlusIcon size={16} color={theme.inkSoft} weight="bold" />
              </Pressable>
              <View style={styles.fill}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Model: ${model.name}. Change`}
                  hitSlop={8}
                  onPress={onPickModel}
                  style={({ pressed }) => [styles.model, pressed && { backgroundColor: theme.muted }]}>
                  <ProviderLogo provider={model.provider} size={15} />
                  <Text numberOfLines={1} style={[styles.modelName, { color: theme.ink }]}>
                    {model.name}
                  </Text>
                  <CaretDownIcon size={11} color={theme.inkFaint} weight="bold" />
                </Pressable>
              </View>
              <VoiceButton voice={voice} disabled={disabled} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Send message"
                accessibilityState={{ disabled: !ready }}
                disabled={!ready}
                hitSlop={8}
                onPress={send}
                style={[styles.send, { backgroundColor: ready ? theme.ink : theme.muted }]}>
                <ArrowUpIcon size={16} color={ready ? theme.onInk : theme.inkFaint} weight="bold" />
              </Pressable>
            </View>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { flexDirection: "row", gap: space.sm, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10 },
  noticeIcon: { marginTop: 2 },
  noticeText: { flex: 1, fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  fill: { flex: 1 },
  frame: { borderRadius: 22, padding: 4 },
  header: { flexDirection: "row", alignItems: "center", gap: space.sm, height: 36, paddingLeft: space.md, paddingRight: 6 },
  // The picture stands 14 over the frame's edge, which is 4 above this line; the frame gives the room.
  raised: { marginTop: 14 },
  watching: { height: 42 },
  preview: { alignSelf: "flex-start", width: 84, height: 52, marginTop: -18, marginRight: space.xs },
  headerText: { flexShrink: 1, fontFamily: font.regular, fontSize: 13 },
  elapsed: { fontFamily: font.regular, fontSize: 13, fontVariant: ["tabular-nums"] },
  inUse: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingHorizontal: 6 },
  inUseLabel: { fontFamily: font.regular, fontSize: 12 },
  stop: {
    marginLeft: "auto",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 26,
    paddingHorizontal: space.sm,
    borderRadius: 6,
  },
  stopLabel: { fontFamily: font.medium, fontSize: 13 },
  box: { borderRadius: 18, borderWidth: 1 },
  bare: { borderColor: "transparent" },
  call: { borderRadius: 32 },
  inputEmpty: { height: 0 },
  input: {
    fontFamily: font.regular,
    fontSize: 16,
    lineHeight: 23,
    minHeight: 52,
    maxHeight: 148,
    paddingHorizontal: space.lg,
    paddingTop: 14,
    paddingBottom: space.xs,
  },
  photos: { gap: space.sm, paddingHorizontal: space.md, paddingTop: space.md },
  photo: { width: 64, height: 64, borderRadius: 12 },
  remove: { position: "absolute", top: -5, right: -5, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  attachError: { fontFamily: font.regular, fontSize: 13, paddingHorizontal: space.lg, paddingTop: space.sm },
  bar: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingHorizontal: 10, paddingTop: space.xs, paddingBottom: 10 },
  attach: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  dim: { opacity: 0.4 },
  model: { alignSelf: "flex-start", maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 6, height: 32, paddingHorizontal: space.sm, borderRadius: 8 },
  modelName: { flexShrink: 1, fontFamily: font.medium, fontSize: 13 },
  send: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
});
