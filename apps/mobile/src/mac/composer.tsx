import { useEffect, useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { ArrowUpIcon } from "phosphor-react-native/src/icons/ArrowUp";
import { CaretDownIcon } from "phosphor-react-native/src/icons/CaretDown";
import { PlusIcon } from "phosphor-react-native/src/icons/Plus";
import { StopIcon } from "phosphor-react-native/src/icons/Stop";
import { XIcon } from "phosphor-react-native/src/icons/X";
import { MAX_PHOTOS, type PhoneMate } from "../../../web/src/lib/phone-link/protocol";
import { MateMascot } from "@/components/mate-mascot";
import { ProviderLogo } from "@/components/provider-logo";
import type { PickedImage } from "@/lib/attachments";
import { font, space, useTheme } from "@/lib/theme";
import { elapsed } from "./chats";
import { faceOf } from "./face";

// The message box of a chat on the Mac: the look of the cloud's
// (components/chat/composer.tsx) with what a Mac can be asked from here,
// which is text, photos, the model, and to stop. A Mac with an older version
// offers neither photos nor the model, and then neither is drawn.

/** The time, each second while something runs. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  return now;
}

export function MacComposer({
  mate,
  text,
  onText,
  photos,
  attaching,
  onAttach,
  onRemovePhoto,
  onPickModel,
  working,
  sending,
  disabled,
  onSend,
  onStop,
}: {
  mate: PhoneMate;
  text: string;
  onText(text: string): void;
  photos: readonly PickedImage[];
  /** Photos are being picked or made ready. */
  attaching: boolean;
  onAttach(): void;
  onRemovePhoto(uri: string): void;
  onPickModel(): void;
  /** Whether it works right now, as far as the phone can know. */
  working: boolean;
  /** The Mac has not said yet that it has the message, which stays in the box until then. */
  sending: boolean;
  /** The Mac is not there, or the mate cannot be written to. */
  disabled: boolean;
  onSend(): void;
  onStop(): void;
}) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const now = useNow(working);
  const ready = !disabled && !sending && !attaching && (text.trim().length > 0 || photos.length > 0);
  const full = attaching || sending || photos.length >= MAX_PHOTOS;
  return (
    <View style={working && [styles.frame, { backgroundColor: theme.muted }]}>
      {working ? (
        <View style={styles.header} accessibilityLiveRegion="polite">
          <MateMascot id={mate.id} name={mate.name} shape={faceOf(mate)} size={20} working />
          <Text numberOfLines={1} style={[styles.headerText, { color: theme.inkSoft }]}>
            {mate.doing || `${mate.name} is working`}
          </Text>
          <Text style={[styles.elapsed, { color: theme.inkFaint }]}>{elapsed(mate.since, now)}</Text>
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
      ) : null}
      <View style={[styles.box, { backgroundColor: theme.background, borderColor: focused ? theme.ringFocus : theme.ring }]}>
        {photos.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.photos}>
            {photos.map((photo, i) => (
              <View key={photo.uri}>
                <Image accessible accessibilityLabel={`Photo ${i + 1}`} source={{ uri: photo.uri }} style={[styles.photo, { backgroundColor: theme.muted }]} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove photo ${i + 1}`}
                  disabled={sending}
                  hitSlop={12}
                  onPress={() => onRemovePhoto(photo.uri)}
                  style={[styles.remove, { backgroundColor: theme.ink }]}>
                  <XIcon size={10} color={theme.onInk} weight="bold" />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        ) : null}
        <TextInput
          accessibilityLabel={`Message ${mate.name}`}
          multiline
          value={text}
          onChangeText={onText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={`Message ${mate.name}`}
          placeholderTextColor={theme.inkFaint}
          // Emptied by code it keeps its old height, so the empty box says its own: none, down to its least.
          style={[styles.input, { color: theme.ink }, text === "" && styles.inputEmpty]}
        />
        <View style={styles.bar}>
          {mate.photos ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Attach photos"
              accessibilityState={{ disabled: disabled || full, busy: attaching }}
              disabled={disabled || full}
              hitSlop={6}
              onPress={onAttach}
              style={({ pressed }) => [styles.attach, { borderColor: theme.ring, backgroundColor: pressed ? theme.muted : "transparent" }, (disabled || full) && styles.dim]}>
              {attaching ? <ActivityIndicator size="small" color={theme.inkFaint} /> : <PlusIcon size={16} color={theme.inkSoft} weight="bold" />}
            </Pressable>
          ) : null}
          <View style={styles.fill}>
            {mate.model ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Model: ${mate.model.name}. Change`}
                accessibilityState={{ disabled }}
                disabled={disabled}
                hitSlop={6}
                onPress={onPickModel}
                style={({ pressed }) => [styles.model, pressed && { backgroundColor: theme.muted }, disabled && styles.dim]}>
                <ProviderLogo provider={mate.model.provider} size={15} />
                <Text numberOfLines={1} style={[styles.modelName, { color: theme.ink }]}>
                  {mate.model.name}
                </Text>
                <CaretDownIcon size={11} color={theme.inkFaint} weight="bold" />
              </Pressable>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send message"
            accessibilityState={{ disabled: !ready, busy: sending }}
            disabled={!ready}
            hitSlop={8}
            onPress={onSend}
            style={[styles.send, { backgroundColor: ready ? theme.ink : theme.muted }]}>
            {sending ? <ActivityIndicator size="small" color={theme.inkFaint} /> : <ArrowUpIcon size={16} color={ready ? theme.onInk : theme.inkFaint} weight="bold" />}
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderRadius: 22, padding: 4 },
  header: { flexDirection: "row", alignItems: "center", gap: space.sm, height: 36, paddingLeft: space.md, paddingRight: 6 },
  headerText: { flexShrink: 1, fontFamily: font.regular, fontSize: 13 },
  elapsed: { fontFamily: font.regular, fontSize: 13, fontVariant: ["tabular-nums"] },
  stop: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 5, height: 26, paddingHorizontal: space.sm, borderRadius: 6 },
  stopLabel: { fontFamily: font.medium, fontSize: 13 },
  box: { borderRadius: 18, borderWidth: 1 },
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
  inputEmpty: { height: 0 },
  photos: { gap: space.sm, paddingHorizontal: space.md, paddingTop: space.md },
  photo: { width: 64, height: 64, borderRadius: 12 },
  remove: { position: "absolute", top: -5, right: -5, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  attach: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  dim: { opacity: 0.4 },
  fill: { flex: 1 },
  model: { alignSelf: "flex-start", maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 6, minHeight: 32, paddingHorizontal: space.sm, borderRadius: 8 },
  modelName: { flexShrink: 1, fontFamily: font.medium, fontSize: 13 },
  bar: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingHorizontal: 10, paddingTop: space.xs, paddingBottom: 10 },
  send: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
});
