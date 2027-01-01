import { useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useMutation, useQuery } from "convex/react";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { UserPlusIcon } from "phosphor-react-native/src/icons/UserPlus";
import { XIcon } from "phosphor-react-native/src/icons/X";
import { Frame } from "@/components/channels/frame";
import { MemberPicker } from "@/components/channels/member-picker";
import { Face } from "@/components/face";
import { NAME_MAX, PURPOSE_MAX, canEdit, canInvite, canRemove, channelSlug, inviteOrder, namesThat } from "@/lib/channel-rules";
import type { Channel, ChannelMember, Who } from "@/lib/channels";
import { api } from "@/lib/convex";
import { channelName } from "@/lib/mate-chat";
import { refusalOf } from "@/lib/refusal";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";

// A channel's card, from its name in the header: who is in it, adding and
// taking out, its name and what it is about, muting, leaving and deleting
// (the web has them in the channel's header, mate-channels.tsx). Only what
// this person may do is there (lib/channel-rules.ts).

const TRY_AGAIN = "Check your connection and try again.";

export function ChannelSheet({
  channel,
  open,
  gone,
  onClose,
  onGoing,
}: {
  channel: Channel;
  open: boolean;
  /** The person is no longer in it: who is may not be asked, and the last answer stands while the sheet closes. */
  gone: boolean;
  onClose(): void;
  /** Leaving or deleting: `work` is under way, and once it is done the channel's screen goes. */
  onGoing(work: Promise<unknown>): Promise<void>;
}) {
  const theme = useTheme();
  const account = useAccount();
  const asked = useQuery(api.mates.channels.members, open && !gone ? { channelId: channel._id } : "skip");
  const [members, setMembers] = useState(asked);
  if (asked !== undefined && asked !== members) setMembers(asked);
  const mates = useQuery(api.mates.directory.mates, open ? { organizationId: account._id } : "skip");
  const invite = useMutation(api.mates.channels.invite);
  const remove = useMutation(api.mates.channels.remove);
  const setMuted = useMutation(api.mates.channels.setMuted);
  const update = useMutation(api.mates.channels.update);
  const leave = useMutation(api.mates.channels.leave);
  const destroy = useMutation(api.mates.channels.destroy);

  const [page, setPage] = useState<"card" | "add" | "edit">("card");
  const [picked, setPicked] = useState<Who[]>([]);
  const [withMates, setWithMates] = useState(true);
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [going, setGoing] = useState<"leave" | "delete" | null>(null);
  const [muting, setMuting] = useState<boolean | null>(null);

  const title = channelName(channel);
  const direct = channel.type === "direct";
  const mayInvite = canInvite(channel);
  const mayEdit = canEdit(channel, (mates ?? []).filter((mate) => mate.yours).map((mate) => mate.principalId));
  const sorted = [...(members ?? [])].sort((a, b) => b.power - a.power || a.name.localeCompare(b.name));
  const inIt = new Set<string>(sorted.map((member) => member.principalId));

  const back = () => {
    setPage("card");
    setPicked([]);
  };
  const close = () => {
    if (saving || going) return;
    back();
    onClose();
  };

  const add = async () => {
    setSaving(true);
    const refused: string[] = [];
    let left = inviteOrder(picked);
    try {
      for (const who of left) {
        const result = await invite({ channelId: channel._id, principalId: who.principalId, withMate: withMates });
        if (!result.ok) refused.push(who.name);
        left = left.filter((p) => p !== who);
      }
      back();
      if (refused.length) Alert.alert("Not everyone was added", `${namesThat(refused, "cannot", "cannot")} be added to this channel.`);
    } catch (error) {
      // Those already in are no longer picked; the rest can be tried again.
      setPicked(left);
      Alert.alert("Not added", refusalOf(error, TRY_AGAIN));
    } finally {
      setSaving(false);
    }
  };

  const takeOut = (member: ChannelMember) => {
    const who = member.name || (member.kind === "agent" ? "this mate" : "this person");
    Alert.alert(`Remove ${who}?`, member.kind === "user" ? "Any mates of theirs here go too." : undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          setRemoving(member.principalId);
          remove({ channelId: channel._id, principalId: member.principalId })
            .catch((error: unknown) => Alert.alert("Not removed", refusalOf(error, TRY_AGAIN)))
            .finally(() => setRemoving(null));
        },
      },
    ]);
  };

  const mute = (muted: boolean) => {
    setMuting(muted);
    setMuted({ channelId: channel._id, muted })
      .catch((error: unknown) => Alert.alert("Not changed", refusalOf(error, TRY_AGAIN)))
      .finally(() => setMuting(null));
  };

  const edit = () => {
    setName(channel.name ?? "");
    setPurpose(channel.purpose ?? "");
    setPage("edit");
  };
  const slug = channelSlug(name);
  const changed = slug !== (channel.name ?? "") || purpose.trim() !== (channel.purpose ?? "");
  const save = async () => {
    setSaving(true);
    try {
      await update({ channelId: channel._id, name: slug, purpose: purpose.trim() });
      back();
    } catch (error) {
      Alert.alert("Not saved", refusalOf(error, TRY_AGAIN));
    } finally {
      setSaving(false);
    }
  };

  const go = (kind: "leave" | "delete") => {
    setGoing(kind);
    onGoing(kind === "leave" ? leave({ channelId: channel._id }) : destroy({ channelId: channel._id })).catch((error: unknown) => {
      setGoing(null);
      Alert.alert(kind === "leave" ? "Still in the channel" : "Not deleted", refusalOf(error, TRY_AGAIN));
    });
  };
  const askToLeave = () => {
    const mine = sorted.filter((member) => member.kind === "agent" && "ownerIsYou" in member && member.ownerIsYou).map((member) => member.name || "Your mate");
    const words = [
      ...(mine.length ? [`${namesThat(mine, "leaves", "leave")} with you.`] : []),
      ...(channel.type === "public" ? [] : ["Someone in it has to add you back."]),
    ];
    Alert.alert(`Leave ${title}?`, words.join(" ") || undefined, [
      { text: "Cancel", style: "cancel" },
      { text: "Leave", style: "destructive", onPress: () => go("leave") },
    ]);
  };
  const askToDelete = () =>
    Alert.alert(`Delete ${title}?`, "It goes away for everyone in it, and anything a mate was asked here is canceled. This cannot be undone.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => go("delete") },
    ]);

  if (page === "add") {
    return (
      <Frame
        open={open}
        title="Add to channel"
        onClose={close}
        onBack={back}
        action={picked.length > 1 ? `Add (${picked.length})` : "Add"}
        onAction={() => void add()}
        ready={picked.length > 0}
        busy={saving}>
        <MemberPicker picked={picked} onPicked={setPicked} withMates={withMates} onWithMates={setWithMates} exclude={inIt} disabled={saving} />
      </Frame>
    );
  }
  if (page === "edit") {
    return (
      <Frame
        open={open}
        title="Edit channel"
        onClose={close}
        onBack={back}
        action="Save"
        onAction={() => void save()}
        ready={changed && (direct || slug.length > 0)}
        busy={saving}>
        <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
          <Text style={[styles.heading, { color: theme.inkFaint }]}>Name</Text>
          <TextInput
            accessibilityLabel="Name"
            value={name}
            onChangeText={(text) => setName(channelSlug(text, true))}
            placeholder={direct ? "channel-name (optional)" : "channel-name"}
            placeholderTextColor={theme.inkFaint}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={NAME_MAX}
            style={[styles.input, { color: theme.ink, backgroundColor: theme.muted }]}
          />
          <Text style={[styles.heading, styles.section, { color: theme.inkFaint }]}>What it&apos;s about</Text>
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
        </ScrollView>
      </Frame>
    );
  }

  const line = { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline };
  return (
    <Frame open={open} title={title} onClose={close} ready={!going}>
      <ScrollView contentContainerStyle={styles.body}>
        {channel.purpose ? <Text style={[styles.about, { color: theme.ink }]}>{channel.purpose}</Text> : null}
        <Text style={[styles.heading, { color: theme.inkFaint }]}>
          {members ? `${members.length} ${members.length === 1 ? "member" : "members"}` : "Members"}
        </Text>
        <View style={[styles.group, { backgroundColor: theme.muted }]}>
          {mayInvite ? (
            <Pressable
              accessibilityRole="button"
              disabled={members === undefined || going !== null}
              onPress={() => setPage("add")}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.mutedPressed }]}>
              <View style={styles.icon}>
                <UserPlusIcon size={22} color={theme.ink} />
              </View>
              <Text style={[styles.name, styles.text, { color: theme.ink }]}>Add people or mates</Text>
            </Pressable>
          ) : null}
          {members === undefined ? (
            <View style={[styles.row, styles.middle, mayInvite && line]}>
              <ActivityIndicator color={theme.inkFaint} />
            </View>
          ) : null}
          {sorted.map((member, i) => {
            const yours = "ownerIsYou" in member && member.ownerIsYou;
            const owner = "ownerName" in member ? member.ownerName : "";
            const called = member.name || (member.kind === "agent" ? "A mate" : "Someone");
            const hint = member.you ? "You" : member.kind === "agent" ? (yours ? "Your mate" : owner ? `${owner}'s mate` : "Mate") : "";
            return (
              <View key={member.principalId} style={[styles.row, (mayInvite || i > 0) && line]}>
                <Face who={{ ...member, name: called }} size={36} />
                <View style={styles.text}>
                  <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
                    {called}
                  </Text>
                  {hint ? (
                    <Text numberOfLines={1} style={[styles.hint, { color: theme.inkSoft }]}>
                      {hint}
                    </Text>
                  ) : null}
                </View>
                {removing === member.principalId ? (
                  <View style={styles.remove}>
                    <ActivityIndicator color={theme.inkFaint} />
                  </View>
                ) : canRemove(channel, { you: member.you, power: member.power, ownerIsYou: yours }) ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${called}`}
                    disabled={removing !== null || going !== null}
                    onPress={() => takeOut(member)}
                    style={({ pressed }) => [styles.remove, pressed && { opacity: 0.5 }]}>
                    <XIcon size={16} color={theme.inkSoft} weight="bold" />
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </View>

        <View style={[styles.group, styles.section, { backgroundColor: theme.muted }]}>
          {mayEdit ? (
            <Pressable
              accessibilityRole="button"
              disabled={going !== null}
              onPress={edit}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.mutedPressed }]}>
              <Text style={[styles.name, styles.text, { color: theme.ink }]}>Edit channel</Text>
              <CaretRightIcon size={14} color={theme.inkFaint} weight="bold" />
            </Pressable>
          ) : null}
          <View style={[styles.row, mayEdit && line]}>
            <Text style={[styles.name, styles.text, { color: theme.ink }]}>Mute</Text>
            <Switch
              accessibilityLabel="Mute"
              value={muting ?? channel.member?.muted ?? false}
              disabled={muting !== null || going !== null}
              onValueChange={mute}
              trackColor={{ true: theme.positive }}
            />
          </View>
        </View>

        <View style={[styles.group, styles.section, { backgroundColor: theme.muted }]}>
          <Last label="Leave channel" busy={going === "leave"} disabled={going !== null || members === undefined} onPress={askToLeave} />
          {channel.canManage ? (
            <View style={line}>
              <Last label="Delete channel" busy={going === "delete"} disabled={going !== null} onPress={askToDelete} />
            </View>
          ) : null}
        </View>
      </ScrollView>
    </Frame>
  );
}

function Last({ label, busy, disabled, onPress }: { label: string; busy: boolean; disabled: boolean; onPress(): void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, styles.middle, pressed && { backgroundColor: theme.mutedPressed }]}>
      {busy ? <ActivityIndicator color={theme.danger} /> : <Text style={[styles.name, { color: theme.danger }]}>{label}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { padding: space.page, paddingBottom: 48 },
  about: { fontFamily: font.regular, fontSize: 16, lineHeight: 23, paddingHorizontal: space.xs, marginBottom: space.xl },
  heading: { fontFamily: font.regular, fontSize: 13, marginBottom: space.sm, paddingHorizontal: space.xs },
  section: { marginTop: space.xl },
  group: { borderRadius: radius.md, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 56, paddingHorizontal: space.lg, paddingVertical: space.sm },
  middle: { justifyContent: "center" },
  icon: { width: 36, alignItems: "center" },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: font.medium, fontSize: 16 },
  hint: { fontFamily: font.regular, fontSize: 13 },
  remove: { width: 44, height: 44, marginRight: -space.md, alignItems: "center", justifyContent: "center" },
  input: { fontFamily: font.regular, fontSize: 16, lineHeight: 23, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: 13 },
  purpose: { minHeight: 104, textAlignVertical: "top" },
});
