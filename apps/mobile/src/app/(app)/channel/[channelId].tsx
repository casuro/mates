import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery } from "convex/react";
import { Stack, useLocalSearchParams } from "expo-router";
// One icon at a time; the types for this path come from tsconfig.json.
import { ArrowUpIcon } from "phosphor-react-native/src/icons/ArrowUp";
import { CaretDownIcon } from "phosphor-react-native/src/icons/CaretDown";
import { HeaderFade } from "@/components/header-fade";
import { MatesMark } from "@/components/mates-mark";
import { Notice } from "@/components/chat/composer";
import { Markdown } from "@/components/chat/markdown";
import { MentionText } from "@/components/chat/mention-text";
import { Button } from "@/components/button";
import { ChannelSheet } from "@/components/channels/channel-sheet";
import { Face } from "@/components/face";
import { MateMascot } from "@/components/mate-mascot";
import { scopeName, useWho, type Channel, type ChannelEvent, type Who } from "@/lib/channels";
import { api, type Id } from "@/lib/convex";
import {
  CHANNEL_GROUP_MS,
  CHANNEL_WAKE_REFUSED,
  CHANNEL_WORKING_MS,
  channelEventShown,
  channelLineText,
  channelName,
  channelWorkingLine,
  describeChannelEvent,
} from "@/lib/mate-chat";
import { mateInk } from "@/lib/mate-look";
import { insertMention, mentionMatches, mentionQuery } from "@/lib/mentions";
import { refusalOf } from "@/lib/refusal";
import { useAccount } from "@/lib/session";
import { font, space, useTheme, type Theme } from "@/lib/theme";
import { useArrived } from "@/lib/use-done";
import { useEndPinned } from "@/lib/use-end-pinned";
import { threadWhen } from "@/lib/when";

// One channel: people and mates in one conversation, as the web shows it
// (apps/web/src/components/mates/mate-channels.tsx). Messages read the way
// a mate's own chat does, yours on the right and everyone else's under
// their face; everything else that happens in a channel (who came and
// went, what was shared, approvals, reports) is one quiet line. It lives in
// Convex, so it is read and posted to directly, and is live.

/** How much of a channel opens at first, and how much more each "earlier" adds, up to what one read returns. */
const PAGE = 50;
const READ_MAX = 200;

/** Whether two messages read as one block: the same sender, a few minutes apart. */
function sameBlock(a: ChannelEvent | undefined, b: ChannelEvent | undefined): boolean {
  return (
    a?.type === "channel.message" &&
    b?.type === "channel.message" &&
    a.senderId === b.senderId &&
    Math.abs(b.createdAt - a.createdAt) < CHANNEL_GROUP_MS
  );
}

function EventLine({
  event,
  previous,
  next,
  who,
  theme,
}: {
  event: ChannelEvent;
  previous?: ChannelEvent;
  next?: ChannelEvent;
  who(principalId: string): Who;
  theme: Theme;
}) {
  if (event.type !== "channel.message") {
    const parts = describeChannelEvent(event, scopeName);
    if (!parts) return null;
    // One centred line, everyone it names by name.
    return (
      <View style={styles.quiet}>
        <Text style={[styles.quietText, { color: theme.inkFaint }]}>
          {channelLineText(parts, (id) => who(id).name)}
          <Text style={{ color: theme.inkFaint }}>{`  ${threadWhen(event.createdAt)}`}</Text>
        </Text>
        {event.type === "channel.approval" && event.attrs?.reason === "requested" && event.body ? (
          <Text style={[styles.quietText, { color: theme.inkSoft }]}>&ldquo;{event.body}&rdquo;</Text>
        ) : null}
      </View>
    );
  }
  const sender = who(event.senderId);
  // Who the message mentioned, for the chips their names are drawn as.
  const mentioned = (event.attrs?.mentions ?? []).map((id) => who(id));
  const plain = !/[*_`#|[\]>]|\n/.test(event.body ?? "");
  const continued = sameBlock(previous, event);
  const last = !sameBlock(event, next);
  const top = continued ? styles.tight : styles.apart;
  // Your messages are dark bubbles on the right, so they stand apart from
  // the many voices in a channel. Everyone else's are soft bubbles on the
  // left, their name above the first in their own colour and their face
  // beside the last, so a run of messages reads as one voice.
  if (sender.you) {
    return (
      <View style={[styles.mine, top]}>
        <View style={[styles.bubble, { backgroundColor: theme.ink }]}>
          <MentionText dark text={event.body ?? ""} members={mentioned} style={[styles.mineText, { color: theme.onInk }]} />
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.theirs, top]}>
      <View style={styles.faceSlot}>{last ? <Face who={sender} size={28} /> : null}</View>
      <View style={styles.theirsBody}>
        {continued ? null : (
          <Text
            numberOfLines={1}
            style={[styles.sender, { color: sender.kind === "agent" ? mateInk(sender.look?.color) : theme.inkSoft }]}>
            {sender.name}
          </Text>
        )}
        <View style={[styles.bubble, styles.theirsBubble, { backgroundColor: theme.muted }]}>
          {/* A mate's reply is Markdown. A plain line that mentions someone
              is drawn with its mentions as chips instead, which Markdown
              here cannot do. */}
          {mentioned.length && plain ? (
            <MentionText text={event.body ?? ""} members={mentioned} style={[styles.mineText, { color: theme.ink }]} />
          ) : (
            <Markdown text={event.body ?? ""} />
          )}
        </View>
      </View>
    </View>
  );
}

function OpenChannel({ channel }: { channel: Channel }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const account = useAccount();
  const [limit, setLimit] = useState(PAGE);
  const page = useQuery(api.mates.channels.read, { channelId: channel._id, newest: true, limit });
  const members = useQuery(api.mates.channels.members, { channelId: channel._id });
  const who = useWho(account._id, members);
  const post = useMutation(api.mates.channels.post);

  // Hold the last page while a bigger one loads, so "earlier" does not blank the channel.
  const [shown, setShown] = useState(page);
  if (page !== undefined && page !== shown) setShown(page);
  const lines = useMemo(() => (shown?.events ?? []).filter(channelEventShown), [shown]);

  // Mates woken here that have not answered yet; one that never does stops
  // showing after CHANNEL_WORKING_MS, by this screen's clock.
  const atWork = useQuery(api.mates.channels.working, { channelId: channel._id });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!atWork?.length) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [atWork]);
  const busy = (atWork ?? []).filter(
    (mate) =>
      now - mate.since < CHANNEL_WORKING_MS &&
      !lines.some((e) => e.type === "channel.message" && e.senderId === mate.principalId && e.createdAt >= mate.since),
  );

  const { list, placed, onContentSizeChange, onLayout, onScroll, followNext, holdPlace } = useEndPinned<ChannelEvent>();
  const [text, setText] = useState("");
  // Where the cursor is when it is not at the end of the text; null when it
  // is, which is nearly always. Kept this way round so that typing, which
  // changes the text and the selection in two events, never leaves the
  // cursor a character behind the text.
  const [caret, setCaret] = useState<number | null>(null);
  const cursor = caret === null ? text.length : Math.min(caret, text.length);
  const [notice, setNotice] = useState<string | null>(null);

  // Typing "@" offers who is in the channel, mates first, and a tap puts
  // the name in: the server reads "@Name" as a mention and wakes the mate.
  const mentionable = useMemo(
    () =>
      (members ?? [])
        .filter((member) => !member.you && member.name)
        .map((member) => ({
          principalId: member.principalId,
          name: member.name,
          kind: member.kind,
          about: member.kind === "agent" ? (member.ownerIsYou ? "Your mate" : member.ownerName ? `${member.ownerName}'s mate` : "A mate") : "",
        }))
        .sort((a, b) => Number(b.kind === "agent") - Number(a.kind === "agent") || a.name.localeCompare(b.name)),
    [members],
  );
  const mention = mentionQuery(text, cursor);
  const offered = mention ? mentionMatches(mention.query, mentionable).slice(0, 5) : [];
  const pick = (name: string) => {
    if (!mention) return;
    const next = insertMention(text, cursor, mention, name);
    setText(next.text);
    setCaret(next.cursor >= next.text.length ? null : next.cursor);
  };
  const ready = text.trim().length > 0;
  const send = () => {
    if (!ready) return;
    const body = text.trim();
    setText("");
    setCaret(null);
    setNotice(null);
    followNext();
    post({ channelId: channel._id, body })
      .then((result) => {
        // A mate the message named may not have been woken; say which, and why.
        const refused = result.wakes.filter((wake) => !wake.woken);
        if (refused.length) {
          setNotice(
            refused.map((wake) => `${who(wake.targetId).name} ${CHANNEL_WAKE_REFUSED[wake.reason] ?? "was not woken"}.`).join(" "),
          );
        }
      })
      .catch((cause: unknown) => {
        setText(body);
        setNotice(cause instanceof Error ? cause.message.replace(/^.*Error: /, "").replace(/\s*Called by client$/, "") : "Could not send");
      });
  };

  const [keyboardUp, setKeyboardUp] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardWillShow", () => setKeyboardUp(true));
    const hide = Keyboard.addListener("keyboardWillHide", () => setKeyboardUp(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // Where this view starts on the screen, for the keyboard to be measured against.
  const box = useRef<ComponentRef<typeof View>>(null);
  const [top, setTop] = useState(0);
  const measure = useCallback(() => {
    box.current?.measureInWindow((_x, y) => setTop(y));
  }, []);

  const earlier = shown && "earlier" in shown && shown.earlier;
  const title = channelName(channel);

  return (
    <View ref={box} onLayout={measure} style={[styles.screen, { backgroundColor: theme.background }]}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={top} style={styles.screen}>
        {shown === undefined ? (
          <View style={styles.center}>
            <ActivityIndicator color={theme.inkFaint} />
          </View>
        ) : (
          <FlatList
            ref={list}
            data={lines}
            keyExtractor={(event) => event._id}
            renderItem={({ item, index }) => (
              <EventLine event={item} previous={lines[index - 1]} next={lines[index + 1]} who={who} theme={theme} />
            )}
            style={placed ? undefined : styles.unplaced}
            contentContainerStyle={styles.thread}
            contentInsetAdjustmentBehavior="automatic"
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            initialNumToRender={PAGE}
            onContentSizeChange={onContentSizeChange}
            onLayout={onLayout}
            onScroll={onScroll}
            scrollEventThrottle={64}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            ListHeaderComponent={
              earlier ? (
                limit < READ_MAX ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      holdPlace();
                      setLimit((now) => Math.min(READ_MAX, now + PAGE));
                    }}
                    style={({ pressed }) => [styles.earlier, pressed && { backgroundColor: theme.muted }]}>
                    <Text style={[styles.earlierLabel, { color: theme.inkSoft }]}>Show earlier</Text>
                  </Pressable>
                ) : (
                  <Text style={[styles.quietText, styles.cap, { color: theme.inkFaint }]}>
                    Only the latest {READ_MAX} events show here.
                  </Text>
                )
              ) : undefined
            }
            ListEmptyComponent={<Text style={[styles.empty, { color: theme.inkFaint }]}>Nothing here yet.</Text>}
            ListFooterComponent={
              busy.length ? (
                <View accessibilityLabel={channelWorkingLine(busy.map((m) => who(m.principalId).name))} style={styles.working}>
                  {busy.map((mate) => {
                    const face = who(mate.principalId);
                    return (
                      <MateMascot
                        key={mate.principalId}
                        id={mate.principalId}
                        name={face.name}
                        shape={face.look?.shape}
                        size={28}
                        working
                      />
                    );
                  })}
                </View>
              ) : undefined
            }
          />
        )}

        <View style={[styles.foot, { paddingBottom: keyboardUp ? space.sm : Math.max(insets.bottom, space.md) }]}>
          {notice ? <Notice tone="danger">{notice}</Notice> : null}
          <View style={[styles.frame, { backgroundColor: theme.muted }]}>
            {/* The line on top, as in a mate's own chat: who is at work
                while a woken mate has not answered, how to wake one otherwise. */}
            <View style={styles.note}>
              <MatesMark size={14} />
              <Text numberOfLines={1} style={[styles.noteText, { color: theme.inkSoft }]}>
                {busy.length
                  ? channelWorkingLine(busy.map((m) => who(m.principalId).name))
                  : "Mention a mate with @ to ask it something"}
              </Text>
            </View>
            {offered.length ? (
              <View style={[styles.mentions, { backgroundColor: theme.background, borderColor: theme.ring }]}>
                {offered.map((member, i) => (
                  <Pressable
                    key={member.principalId}
                    accessibilityRole="button"
                    accessibilityLabel={`Mention ${member.name}`}
                    onPress={() => pick(member.name)}
                    style={({ pressed }) => [
                      styles.mention,
                      i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline },
                      pressed && { backgroundColor: theme.muted },
                    ]}>
                    <Face who={who(member.principalId)} size={26} />
                    <Text numberOfLines={1} style={[styles.mentionName, { color: theme.ink }]}>
                      {member.name}
                    </Text>
                    {member.about ? <Text style={[styles.mentionAbout, { color: theme.inkFaint }]}>{member.about}</Text> : null}
                  </Pressable>
                ))}
              </View>
            ) : null}
            <View style={[styles.box, { backgroundColor: theme.background, borderColor: theme.ring }]}>
              <TextInput
                accessibilityLabel={`Message ${title}`}
                multiline
                value={text}
                onChangeText={setText}
                onSelectionChange={(event) => {
                  const end = event.nativeEvent.selection.end;
                  setCaret(end >= text.length ? null : end);
                }}
                placeholder="Message"
                placeholderTextColor={theme.inkFaint}
                // Emptied by code it keeps its old height, so the empty box says its own: none, down to its least.
              style={[styles.input, { color: theme.ink }, text === "" && styles.inputEmpty]}
              />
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
          </View>
        </View>
        <HeaderFade />
      </KeyboardAvoidingView>
    </View>
  );
}

/** A public channel the person is not in: only its members read it. */
function JoinChannel({ channel }: { channel: Channel }) {
  const theme = useTheme();
  const join = useMutation(api.mates.channels.join);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <View style={[styles.center, { backgroundColor: theme.background }]}>
      <Text style={[styles.goneTitle, { color: theme.ink }]}>{channelName(channel)}</Text>
      {channel.purpose ? <Text style={[styles.goneBody, { color: theme.inkSoft }]}>{channel.purpose}</Text> : null}
      {error ? (
        <Text accessibilityRole="alert" style={[styles.goneBody, { color: theme.danger }]}>
          {error}
        </Text>
      ) : null}
      <View style={styles.join}>
        <Button
          label="Join channel"
          busy={joining}
          onPress={() => {
            setJoining(true);
            setError(null);
            join({ channelId: channel._id })
              .catch((cause: unknown) => setError(refusalOf(cause, "Could not join")))
              .finally(() => setJoining(false));
          }}
        />
      </View>
    </View>
  );
}

export default function ChannelScreen() {
  const theme = useTheme();
  const account = useAccount();
  const { channelId } = useLocalSearchParams<{ channelId: string }>();
  const channels = useQuery(api.mates.channels.list, { organizationId: account._id });
  const live = channels?.find((c) => c._id === (channelId as Id<"mateChannels">));
  const [card, setCard] = useState(false);
  // The channel as it was when the person left or deleted it: its sheet has
  // something to close over, and "not found" never shows on the way home.
  const [going, setGoing] = useState<Channel | null>(null);
  const channel = live?.member ? live : (going ?? live);
  const title = channel ? channelName(channel) : "";
  const goHome = useArrived();
  const leaving = async (work: Promise<unknown>) => {
    setGoing(channel ?? null);
    try {
      await work;
    } catch (error) {
      setGoing(null);
      throw error;
    }
    setCard(false);
    goHome();
  };
  return (
    <>
      <Stack.Screen
        options={{
          title,
          headerTitle: channel?.member
            ? () => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${title}, members and settings`}
                  hitSlop={8}
                  onPress={() => setCard(true)}
                  style={({ pressed }) => [styles.headerName, pressed && { opacity: 0.6 }]}>
                  <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.headerLabel, { color: theme.ink }]}>
                    {title}
                  </Text>
                  <CaretDownIcon size={12} color={theme.inkSoft} weight="bold" />
                </Pressable>
              )
            : undefined,
        }}
      />
      {channel?.member ? <ChannelSheet key={channel._id} channel={channel} open={card} gone={!live?.member} onClose={() => setCard(false)} onGoing={leaving} /> : null}
      {going && !live?.member ? (
        <View style={[styles.center, { backgroundColor: theme.background }]}>
          <ActivityIndicator color={theme.inkFaint} />
        </View>
      ) : channel && !channel.member ? (
        <JoinChannel channel={channel} />
      ) : channel ? (
        <OpenChannel key={channel._id} channel={channel} />
      ) : (
        <View style={[styles.center, { backgroundColor: theme.background }]}>
          {channels === undefined ? (
            <ActivityIndicator color={theme.inkFaint} />
          ) : (
            <>
              <Text style={[styles.goneTitle, { color: theme.ink }]}>Channel not found</Text>
              <Text style={[styles.goneBody, { color: theme.inkSoft }]}>It is private, or you are no longer in it.</Text>
            </>
          )}
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: space.xxl, gap: space.xs },
  unplaced: { opacity: 0 },
  thread: { paddingHorizontal: space.md, paddingVertical: space.md },
  quiet: { paddingHorizontal: space.lg, paddingVertical: space.sm, gap: 2 },
  quietText: { fontFamily: font.regular, fontSize: 12, lineHeight: 18, textAlign: "center" },
  cap: { paddingVertical: space.sm },
  apart: { marginTop: space.xl },
  tight: { marginTop: 6 },
  mine: { alignItems: "flex-end" },
  theirs: { flexDirection: "row", alignItems: "flex-end", gap: space.sm },
  faceSlot: { width: 28, height: 28 },
  theirsBody: { flex: 1, alignItems: "flex-start" },
  sender: { fontFamily: font.regular, fontSize: 12, marginBottom: space.xs, paddingLeft: space.lg },
  bubble: { maxWidth: "85%", borderRadius: 12, paddingHorizontal: space.lg, paddingVertical: 10 },
  theirsBubble: { maxWidth: "92%" },
  mineText: { fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  earlier: { alignSelf: "center", height: 30, paddingHorizontal: space.md, borderRadius: 15, justifyContent: "center", marginBottom: space.sm },
  earlierLabel: { fontFamily: font.regular, fontSize: 13 },
  empty: { fontFamily: font.regular, fontSize: 14, textAlign: "center", paddingVertical: 48 },
  working: { flexDirection: "row", gap: space.sm, marginTop: space.lg, paddingLeft: 2 },
  foot: { paddingHorizontal: space.md, paddingTop: space.sm, gap: space.sm },
  frame: { borderRadius: 22, padding: 4 },
  note: { flexDirection: "row", alignItems: "center", gap: space.sm, height: 36, paddingHorizontal: space.md },
  noteText: { flex: 1, fontFamily: font.regular, fontSize: 13 },
  mentions: { borderRadius: 18, borderWidth: 1, marginBottom: 4, overflow: "hidden" },
  mention: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 46, paddingHorizontal: space.md },
  mentionName: { flexShrink: 1, fontFamily: font.medium, fontSize: 15 },
  mentionAbout: { marginLeft: "auto", fontFamily: font.regular, fontSize: 13 },
  box: { flexDirection: "row", alignItems: "flex-end", gap: space.sm, borderRadius: 18, borderWidth: 1, paddingLeft: space.lg, paddingRight: 10, paddingVertical: 8 },
  inputEmpty: { height: 0 },
  input: { flex: 1, fontFamily: font.regular, fontSize: 16, lineHeight: 23, minHeight: 34, maxHeight: 148, paddingTop: 5, paddingBottom: 5 },
  send: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  headerName: { minHeight: 44, maxWidth: 220, flexDirection: "row", alignItems: "center", gap: 6 },
  headerLabel: { flexShrink: 1, fontFamily: font.medium, fontSize: 17 },
  join: { marginTop: space.lg },
  goneTitle: { fontFamily: font.medium, fontSize: 17 },
  goneBody: { fontFamily: font.regular, fontSize: 14, textAlign: "center" },
});
