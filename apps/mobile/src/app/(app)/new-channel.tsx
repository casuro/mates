import { useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useMutation } from "convex/react";
import { useRouter } from "expo-router";
// One icon at a time; the types for these paths come from tsconfig.json.
import { GlobeIcon } from "phosphor-react-native/src/icons/Globe";
import { LockSimpleIcon } from "phosphor-react-native/src/icons/LockSimple";
import { UserPlusIcon } from "phosphor-react-native/src/icons/UserPlus";
import { XIcon } from "phosphor-react-native/src/icons/X";
import { Button } from "@/components/button";
import { Frame } from "@/components/channels/frame";
import { MemberPicker } from "@/components/channels/member-picker";
import { Face } from "@/components/face";
import { MEMBERS_MAX, NAME_MAX, PURPOSE_MAX, channelSlug } from "@/lib/channel-rules";
import type { Who } from "@/lib/channels";
import { api } from "@/lib/convex";
import { refusalOf } from "@/lib/refusal";
import { useAccount, useSession } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";

// A new channel, asking what the web's dialog asks (new-channel-dialog.tsx):
// a name, what it is about, whether it is public, and who is in it. It opens
// straight into the channel.

export default function NewChannel() {
  const theme = useTheme();
  const router = useRouter();
  const account = useAccount();
  const session = useSession();
  const create = useMutation(api.mates.channels.create);

  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [picked, setPicked] = useState<Who[]>([]);
  const [withMates, setWithMates] = useState(true);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slug = channelSlug(name);
  const you: Who = {
    principalId: "you",
    name: "You",
    kind: "user",
    you: true,
    ...(session.status === "ready" && session.user.imageUrl ? { imageUrl: session.user.imageUrl } : {}),
  };

  const save = async () => {
    if (!slug || saving) return;
    if (picked.length > MEMBERS_MAX) {
      setError(`A channel opens with at most ${MEMBERS_MAX} members.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await create({
        organizationId: account._id,
        type: isPublic ? "public" : "private",
        name: slug,
        ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
        members: picked.map((who) => who.principalId),
        withMates,
      });
      if (result.ok) {
        // The new channel takes this page's place: back goes home.
        router.replace({ pathname: "/channel/[channelId]", params: { channelId: result.channelId } });
        return;
      }
      // Its own words name an id, not a person.
      setError("Someone you picked cannot be added. Take them out and try again.");
    } catch (cause) {
      setError(refusalOf(cause, "Could not create the channel"));
    }
    setSaving(false);
  };

  const line = { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline };
  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.screen, { backgroundColor: theme.background }]}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
        <Text style={[styles.label, styles.first, { color: theme.inkFaint }]}>Name</Text>
        <TextInput
          accessibilityLabel="Name"
          value={name}
          onChangeText={(text) => setName(channelSlug(text, true))}
          placeholder="channel-name"
          placeholderTextColor={theme.inkFaint}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={NAME_MAX}
          style={[styles.input, { color: theme.ink, backgroundColor: theme.muted }]}
        />

        <Text style={[styles.label, { color: theme.inkFaint }]}>What it&apos;s about</Text>
        <TextInput
          accessibilityLabel="What it's about"
          multiline
          value={purpose}
          onChangeText={setPurpose}
          placeholder="Optional"
          placeholderTextColor={theme.inkFaint}
          maxLength={PURPOSE_MAX}
          style={[styles.input, styles.purpose, { color: theme.ink, backgroundColor: theme.muted }]}
        />

        <View accessibilityRole="radiogroup" accessibilityLabel="Visibility" style={[styles.segments, { backgroundColor: theme.muted }]}>
          {[
            { open: false, label: "Private", Icon: LockSimpleIcon },
            { open: true, label: "Public", Icon: GlobeIcon },
          ].map(({ open, label, Icon }) => {
            const on = open === isPublic;
            const ink = on ? theme.onInk : theme.ink;
            return (
              <Pressable
                key={label}
                accessibilityRole="radio"
                accessibilityLabel={label}
                accessibilityState={{ checked: on }}
                onPress={() => setIsPublic(open)}
                style={[styles.segment, on && { backgroundColor: theme.ink }]}>
                <Icon size={17} color={ink} />
                <Text style={[styles.name, { color: ink }]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.label, { color: theme.inkFaint }]}>Members</Text>
        <View style={[styles.group, { backgroundColor: theme.muted }]}>
          <Pressable
            accessibilityRole="button"
            disabled={saving}
            onPress={() => setPicking(true)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.mutedPressed }]}>
            <View style={styles.icon}>
              <UserPlusIcon size={22} color={theme.ink} />
            </View>
            <Text style={[styles.name, styles.text, { color: theme.ink }]}>Add people or mates</Text>
          </Pressable>
          {[you, ...picked].map((who) => (
            <View key={who.principalId} style={[styles.row, line]}>
              <Face who={who} size={36} />
              <Text numberOfLines={1} style={[styles.name, styles.text, { color: theme.ink }]}>
                {who.name}
              </Text>
              {who.you ? null : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Take out ${who.name}`}
                  disabled={saving}
                  onPress={() => setPicked((all) => all.filter((p) => p.principalId !== who.principalId))}
                  style={({ pressed }) => [styles.remove, pressed && { opacity: 0.5 }]}>
                  <XIcon size={16} color={theme.inkSoft} weight="bold" />
                </Pressable>
              )}
            </View>
          ))}
          <View style={[styles.row, line]}>
            <Text style={[styles.name, styles.text, { color: theme.ink }]}>Include everyone&apos;s mate</Text>
            <Switch
              accessibilityLabel="Include everyone's mate"
              value={withMates}
              disabled={saving}
              onValueChange={(on) => {
                if (on) setPicked((all) => all.filter((p) => p.kind === "user"));
                setWithMates(on);
              }}
              trackColor={{ true: theme.positive }}
            />
          </View>
        </View>

        {error ? (
          <Text accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>
            {error}
          </Text>
        ) : null}
        <View style={styles.action}>
          <Button label="Create channel" onPress={() => void save()} busy={saving} disabled={!slug} />
        </View>
      </ScrollView>
      <Frame open={picking} title="Add to channel" onClose={() => setPicking(false)}>
        <MemberPicker picked={picked} onPicked={setPicked} withMates={withMates} onWithMates={setWithMates} />
      </Frame>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { padding: space.page, paddingBottom: 48 },
  label: { fontFamily: font.regular, fontSize: 13, marginTop: space.xl, marginBottom: space.sm, paddingHorizontal: space.xs },
  first: { marginTop: space.sm },
  input: { fontFamily: font.regular, fontSize: 16, lineHeight: 23, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: 13 },
  purpose: { minHeight: 92, textAlignVertical: "top" },
  segments: { flexDirection: "row", marginTop: space.xl, padding: 4, borderRadius: radius.pill },
  segment: { flex: 1, minHeight: 44, flexDirection: "row", gap: space.sm, alignItems: "center", justifyContent: "center", borderRadius: radius.pill },
  group: { borderRadius: radius.md, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 56, paddingHorizontal: space.lg, paddingVertical: space.sm },
  icon: { width: 36, alignItems: "center" },
  text: { flex: 1 },
  name: { fontFamily: font.medium, fontSize: 16 },
  remove: { width: 44, height: 44, marginRight: -space.md, alignItems: "center", justifyContent: "center" },
  error: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, marginTop: space.lg },
  action: { marginTop: space.xxl },
});
