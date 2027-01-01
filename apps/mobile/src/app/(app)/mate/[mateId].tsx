import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAction, useMutation, useQuery } from "convex/react";
import { randomUUID } from "expo-crypto";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { ChatApprovals } from "@/components/approvals/chat-approvals";
import { approvalsHere } from "@/components/approvals/request";
import { withoutSpoken } from "@/components/chat/call-rows";
import { Composer, Notice } from "@/components/chat/composer";
import { ComputerPreview, ComputerSheet, useMateComputer } from "@/components/chat/mate-computer";
import { ModelSheet } from "@/components/chat/model-sheet";
import { Thread } from "@/components/chat/thread";
import { usePhoneAsk, VerifyPhoneEntry } from "@/components/verify-phone";
import { Glass } from "@/components/glass";
import { HeaderFade } from "@/components/header-fade";
import { MateMascot } from "@/components/mate-mascot";
import type { PickedImage } from "@/lib/attachments";
import { api, type Doc, type Id } from "@/lib/convex";
import {
  answersOnly,
  applyEdits,
  chatDigest,
  formatElapsed,
  latestReply,
  loadedSince,
  macOf,
  mateLiveStatus,
  mateMoment,
  mateVoice,
  onItsWay,
  projectAgentTranscript,
  sendKeys,
  settlementReason,
  spokenTurn,
  spokenTurns,
  typedTurn,
  withMacItems,
  withoutOtherChannels,
} from "@/lib/mate-chat";
import { useMacItems } from "@/lib/use-mac-items";
import { useMateConversation } from "@/lib/mate-conversation";
import { MateSheet } from "@/components/chat/mate-sheet";
import { setChatInView } from "@/lib/chat-in-view";
import { useAccount } from "@/lib/session";
import { font, radius, space, useTheme } from "@/lib/theme";
import { threadRows, type ThreadRow } from "@/lib/thread-rows";
import { useThrottledValue } from "@/lib/use-throttled-value";
import { useVoiceCall } from "@/lib/use-voice-call";
import { queuedKey, useMessageQueue } from "@/lib/use-message-queue";

// The router's id and the model a mate with none runs on
// (apps/web/convex/lib/ai/routing.ts CASURO_AUTO, convex/mates/defaults.ts
// DEFAULT_MATE_MODEL).
const CASURO_AUTO = "casuro/auto";
const DEFAULT_MATE_MODEL = "anthropic/claude-sonnet-4.6";

// One mate's conversation: the same thread the web chat shows, read and
// sent through the web app's proxy, drawn by the rules both apps share
// (lib/mate-chat). It opens at the newest message; older pages are read on
// the way up.

/** How often an open chat says the owner is here (the web page's PRESENCE_EVERY_MS). */
const PRESENCE_EVERY_MS = 2 * 60_000;

const SUGGESTIONS = [
  "Introduce yourself and what you can do",
  "Open Google Calendar so I can log you in",
  "Find three events worth going to this weekend",
];

// The owner has this chat on screen: on arrival, every couple of minutes,
// and on coming back to the app. What the mate goes by when deciding
// whether the chat is enough to reach them.
function useOwnerPresence(mateId: Id<"mates">) {
  const markSeen = useMutation(api.mates.index.markOwnerSeen);
  // Off screen or the app put away, a reply is worth a push (convex/mates/push.ts).
  const markLeft = useMutation(api.mates.index.markOwnerLeft);
  useFocusEffect(
    useCallback(() => {
      const left = () => void markLeft({ mateId }).catch(() => undefined);
      const seen = () => {
        if (AppState.currentState === "active") void markSeen({ mateId }).catch(() => undefined);
      };
      setChatInView(mateId);
      seen();
      const timer = setInterval(seen, PRESENCE_EVERY_MS);
      const subscription = AppState.addEventListener("change", (state) => (state === "active" ? seen() : left()));
      return () => {
        clearInterval(timer);
        subscription.remove();
        setChatInView(null);
        left();
      };
    }, [markSeen, markLeft, mateId]),
  );
}

/** Whether the keyboard is up: the message box then sits on it, with no room left for the home indicator. */
function useKeyboardUp(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardWillShow", () => setUp(true));
    const hide = Keyboard.addListener("keyboardWillHide", () => setUp(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return up;
}

/** Seconds since the mate got busy, ticking; 0 at rest. */
function useElapsed(busy: boolean): number {
  const [clock, setClock] = useState<{ begin: number; now: number } | null>(null);
  useEffect(() => {
    if (!busy) return;
    const begin = Date.now();
    const id = setInterval(() => setClock({ begin, now: Date.now() }), 1000);
    return () => {
      clearInterval(id);
      setClock(null);
    };
  }, [busy]);
  return clock ? Math.floor((clock.now - clock.begin) / 1000) : 0;
}

function Chat({ mate }: { mate: Doc<"mates"> }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const account = useAccount();
  const conversation = useMateConversation(mate._id, account._id);
  // Whether a send would be refused for credits (mates.index.spendStanding).
  const standing = useQuery(api.mates.index.spendStanding, { mateId: mate._id });
  // What it waits on its owner for, answered above the message box.
  const pending = useQuery(api.mates.approvals.pendingForOwner, { organizationId: mate.organizationId });
  const requests = useMemo(() => approvalsHere(pending, mate._id), [pending, mate._id]);
  // What an edition asks of a new person (components/verify-phone.tsx): while
  // it does, the chat offers that in place of "Out of credits".
  const phoneAsk = usePhoneAsk();
  useOwnerPresence(mate._id);

  // Busy while the newest submission is unsettled: a browser task spends
  // its time in tool calls with no text, and a reopened chat would otherwise
  // show it as idle.
  const lastMessage = conversation.messages[conversation.messages.length - 1];
  const unsettled =
    lastMessage?.submissionId !== undefined &&
    !conversation.settlements.some((s) => s.submissionId === lastMessage.submissionId);
  const busy =
    conversation.status === "submitted" ||
    conversation.status === "streaming" ||
    unsettled ||
    onItsWay(conversation.messages, conversation.failedSends);

  const lastSettlement = conversation.settlements[conversation.settlements.length - 1];
  const failure =
    !busy && lastSettlement && lastSettlement.outcome !== "completed"
      ? { outcome: lastSettlement.outcome, reason: settlementReason(lastSettlement.error) }
      : null;

  const messages = useThrottledValue(conversation.messages, 300);

  // A routine can start the conversation while nobody is looking; while it
  // is absent, re-check every few seconds so the thread shows up on its own.
  const absent = conversation.historyReady && conversation.messages.length === 0;
  const { refresh } = conversation;
  useEffect(() => {
    if (!absent) return;
    const interval = setInterval(refresh, 4000);
    return () => clearInterval(interval);
  }, [absent, refresh]);

  // What was said to the mate on its owner's Macs while Casuro was out of
  // reach. Only drawn: whether the mate is busy
  // and what it said last are read from the conversation alone. Scrolling up
  // reads the conversation first, then what was said before it began.
  const since = useMemo(() => loadedSince(messages), [messages]);
  const macs = useMacItems(mate._id, since);
  const { items: macItems, loadOlder: loadOlderMac } = macs;
  const { hasOlder: hasOlderMessages, loadOlder: loadOlderMessages } = conversation;
  const hasOlder = hasOlderMessages || macs.hasOlder;
  const loadingOlder = conversation.loadingOlder || macs.loadingOlder;
  const loadOlder = useCallback(
    () => (hasOlderMessages ? void loadOlderMessages() : loadOlderMac()),
    [hasOlderMessages, loadOlderMessages, loadOlderMac],
  );

  // The same steps as the web chat (mate-chat-panel.tsx): what was said on
  // Telegram or Slack stays there, the owner's edits redraw the thread, and
  // with Show reasoning off a reply is just its answer. What a voice call
  // handed over is left out; its reply is not.
  const { failedSends } = conversation;
  const rows = useMemo<ThreadRow[]>(() => {
    // The Macs' items go in after the edits, which would cut them away.
    const here = withMacItems(applyEdits(withoutOtherChannels(messages)), macItems, {
      loaded: messages,
      hasOlder: hasOlderMessages,
    });
    const projected = projectAgentTranscript(mate.showReasoning ? here : answersOnly(here), {
      leadKey: "mate",
      includeToolCalls: true,
      visibleOnly: false,
      leadWorking: busy,
      deliveryPart: "delivery",
      workHidden: !mate.showReasoning,
      runs: true,
      dataFor: (key, { working, message }) => {
        const moment = working ? mateMoment(message) : undefined;
        return { agent: key, ...(working !== undefined ? { working } : {}), ...(moment ? { moment } : {}) };
      },
    });
    // When each message was sent, for the dividers that head an exchange.
    const sentAt = new Map<string, number>();
    const onMac = new Map<string, string>();
    for (const message of here) {
      const at = message.timestamp ? Date.parse(message.timestamp) : NaN;
      if (!Number.isNaN(at)) sentAt.set(message.id, at);
      const mac = macOf(message);
      if (mac !== null) onMac.set(message.id, mac);
    }
    return withoutSpoken(threadRows(projected.list, sentAt, onMac), spokenTurns(messages, failedSends));
  }, [messages, macItems, hasOlderMessages, busy, mate.showReasoning, failedSends]);

  // A newest page can hold nothing this window shows (system notes, a Slack
  // exchange); older pages are read until something does or the start is in.
  const settled = conversation.historyReady && (conversation.messages.length === 0 || messages.length > 0);
  // A time on its own is nothing: what it headed was spoken in a call.
  const something = rows.some((row) => row.kind !== "time");
  useEffect(() => {
    if (settled && !something && hasOlder && !loadingOlder) loadOlder();
  }, [settled, something, hasOlder, loadingOlder, loadOlder]);
  const ready = settled && (something || (!hasOlder && macs.ready));

  // A reply held down and reported: why, in the person's words if they
  // have any, then filed with us (convex/mates/reports.ts).
  const fileReport = useMutation(api.mates.reports.report);
  const reportReply = useCallback(
    (text: string) => {
      Alert.prompt(
        "Report this reply",
        "Tell us what's wrong with it. We read every report.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Report",
            style: "destructive",
            onPress: (reason?: string) => {
              fileReport({ mateId: mate._id, text, reason: reason?.trim() || undefined }).then(
                () => Alert.alert("Reported", "Thank you. We'll look at it."),
                () => Alert.alert("Not reported", "Check your connection and try again."),
              );
            },
          },
        ],
        "plain-text",
      );
    },
    [fileReport, mate._id],
  );

  const [sendError, setSendError] = useState<string | null>(null);
  const [sends, setSends] = useState(0);
  // Each message goes under a key of its own, kept for when it is sent
  // again, so that one is never answered twice (lib/mate-chat/send-keys.ts).
  const { sendMessage } = conversation;
  const [keys] = useState(() => sendKeys(() => `phone:${randomUUID()}`));
  const said = useRef(conversation.messages);
  useEffect(() => {
    said.current = conversation.messages;
  }, [conversation.messages]);
  const send = useCallback(
    (text: string, images: PickedImage[] = [], { follow = true, key }: { follow?: boolean; key?: string } = {}) => {
      setSendError(null);
      // The owner's own message is scrolled to, wherever they were reading;
      // one that waited and goes out by itself is not.
      if (follow) setSends((count) => count + 1);
      // Photos go as Flue's image attachments, as the web sends them; a
      // message of photos alone still says something.
      const attachments = images.map(({ type, data, mimeType, filename }) => ({ type, data, mimeType, filename }));
      const words = typedTurn(text) || "See the attached image(s).";
      const deliver = (idempotencyKey: string) =>
        sendMessage(words, { idempotencyKey, ...(attachments.length ? { images: attachments } : {}) });
      return (key ? deliver(key) : keys.send(words, attachments, said.current, deliver)).catch((error: unknown) => {
        setSendError(settlementReason(error) || "The message could not be sent");
        throw error;
      });
    },
    [sendMessage, keys],
  );

  // The owner can talk to the mate instead of typing: what they say is sent
  // as their message, which the thread leaves out unless it never got there,
  // and the voice says how it went.
  const openCall = useAction(api.mates.voice.open);
  const status = mateLiveStatus(messages, mate.name);
  const { stop } = conversation;
  const voice = useVoiceCall(mate._id, {
    instructions: mateVoice(mate.name),
    open: (offer) => openCall({ mateId: mate._id, ...offer }),
    before: chatDigest(conversation.messages, mate.name),
    busy,
    step: status,
    reply: latestReply(conversation.messages),
    failure: failure ? (failure.reason ?? `The turn ${failure.outcome === "aborted" ? "was stopped" : "failed"}`) : "",
    send: (words) => {
      setSendError(null);
      setSends((count) => count + 1);
      return sendMessage(spokenTurn(words), { idempotencyKey: `phone:${randomUUID()}` }).catch((error: unknown) => {
        setSendError(settlementReason(error) || "The message could not be sent");
        throw error;
      });
    },
    stop,
  });

  // The owner types: it goes out at once, or waits while the mate works.
  const blocked = standing ? !standing.canSpend : false;
  const say = (text: string, images: PickedImage[] = [], options?: { follow?: boolean; key?: string }) => {
    if (text) voice.typed(text);
    return send(text, images, options);
  };
  const queue = useMessageQueue(mate._id, {
    open: conversation.historyReady,
    busy,
    held: Boolean(failure) || blocked,
    send: (item, pushed) => say(item.text, item.images, { follow: pushed, key: queuedKey(item) }),
  });
  const type = (text: string, images: PickedImage[] = []) => {
    // What did not go is said over the message box.
    if (!queue.take(text, images)) say(text, images).catch(() => undefined);
  };

  const computer = useMateComputer(mate, busy, messages);
  const elapsed = useElapsed(busy);
  const keyboardUp = useKeyboardUp();

  // Where this view starts on the screen, below the header: what the
  // keyboard has to be measured against.
  const box = useRef<ComponentRef<typeof View>>(null);
  const [top, setTop] = useState(0);
  const measure = useCallback(() => {
    box.current?.measureInWindow((_x, y) => setTop(y));
  }, []);

  // The model the mate runs on, named as the organisation knows it. Auto-mate
  // picks a model per message; a pinned model is named from the list the
  // web's selector offers.
  const auto = (mate.model ?? "") === CASURO_AUTO;
  const modelOptions = useQuery(api.mates.index.modelOptions, {
    organizationId: mate.organizationId,
    ...(mate.model ? { current: mate.model } : {}),
  });
  const modelId = mate.model ?? DEFAULT_MATE_MODEL;
  const modelOption = modelOptions?.find((option) => option.id === modelId);
  const modelName = modelOption?.label ?? (auto ? "Auto-mate" : (modelId.split("/").pop() ?? modelId));
  const modelProvider = modelOption?.provider ?? (auto ? "casuro" : modelId.split("/")[0]);

  // Changing it, from the sheet the model's name opens: saved at once, and
  // the next message runs on it.
  const updateMate = useMutation(api.mates.index.update);
  const [modelSheet, setModelSheet] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const change = useCallback(
    (patch: { model?: string; thinkingLevel?: string }) => {
      setModelError(null);
      updateMate({ mateId: mate._id, ...patch }).catch((error: unknown) => {
        setModelError(error instanceof Error ? error.message.replace(/^.*Error: /, "") : "Could not change the model");
      });
    },
    [updateMate, mate._id],
  );

  return (
    <View ref={box} onLayout={measure} style={[styles.screen, { backgroundColor: theme.background }]}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={top} style={styles.screen}>
        {!ready ? (
          <View style={styles.center}>
            <ActivityIndicator color={theme.inkFaint} />
          </View>
        ) : !something ? (
          <View style={styles.center}>
            <MateMascot id={mate._id} name={mate.name} shape={mate.shape} size={88} />
            <Text style={[styles.welcome, { color: theme.ink }]}>Tell {mate.name} what to do</Text>
            <View style={styles.suggestions}>
              {/* No room for both on a small phone. */}
              {(requests.length ? [] : SUGGESTIONS).map((suggestion) => (
                <Pressable
                  key={suggestion}
                  accessibilityRole="button"
                  disabled={blocked}
                  onPress={() => type(suggestion)}
                  style={({ pressed }) => [styles.suggestion, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
                  <Text style={[styles.suggestionText, { color: theme.ink }]}>{suggestion}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : (
          <Thread
            rows={rows}
            sends={sends}
            hasOlder={hasOlder}
            loadingOlder={loadingOlder}
            loadOlder={loadOlder}
            onReport={reportReply}
          />
        )}

        <View style={[styles.foot, { paddingBottom: keyboardUp ? space.sm : Math.max(insets.bottom, space.md) }]}>
          {blocked && phoneAsk ? (
            <VerifyPhoneEntry variant="notice" />
          ) : blocked ? (
            <Notice tone="warning">
              {standing?.blockedReason ?? "Out of credits"}. {mate.name} answers again once there are credits.
            </Notice>
          ) : null}
          {failure ? (
            <Notice tone="danger">
              {mate.name}&apos;s last turn {failure.outcome === "aborted" ? "was stopped" : "failed"}
              {failure.reason ? `: ${failure.reason}` : ""}. Send a message to continue.
            </Notice>
          ) : null}
          {sendError ? <Notice tone="danger">{sendError}. Try again.</Notice> : null}
          <ChatApprovals requests={requests} compact={keyboardUp} />
          <Composer
            mate={mate}
            model={{ name: modelName, provider: modelProvider, auto }}
            working={busy ? { status, elapsed: formatElapsed(elapsed) } : null}
            disabled={blocked}
            voice={voice}
            preview={computer ? <ComputerPreview mate={mate} computer={computer} status={status} /> : null}
            queue={queue}
            onSend={type}
            onStop={() => void stop()}
            onPickModel={() => {
              setModelError(null);
              setModelSheet(true);
            }}
          />
        </View>
        <HeaderFade />
        <ComputerSheet mate={mate} computer={computer} status={status} />
        <ModelSheet
          open={modelSheet}
          onClose={() => setModelSheet(false)}
          options={modelOptions ?? []}
          model={modelId}
          auto={auto}
          thinkingLevel={mate.thinkingLevel ?? "low"}
          error={modelError}
          onPickModel={(id) => {
            if (id !== modelId) change({ model: id });
          }}
          onPickThinking={(id) => {
            if (id !== (mate.thinkingLevel ?? "low")) change({ thinkingLevel: id });
          }}
        />
      </KeyboardAvoidingView>
    </View>
  );
}

// The mate in the header: its face and name in one glass pill, as the
// header's own buttons are.
// Tapped, it opens the mate's card (components/chat/mate-sheet.tsx).
function HeaderMate({ mate, onPress }: { mate: Doc<"mates">; onPress(): void }) {
  const theme = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={mate.name} accessibilityHint="Opens this mate's card" onPress={onPress}>
      <Glass interactive style={styles.headerMate}>
        <MateMascot id={mate._id} name={mate.name} shape={mate.shape} size={26} />
        <Text numberOfLines={1} style={[styles.headerName, { color: theme.ink }]}>
          {mate.name}
        </Text>
      </Glass>
    </Pressable>
  );
}

export default function MateChat() {
  const theme = useTheme();
  const { mateId } = useLocalSearchParams<{ mateId: string }>();
  const mate = useQuery(api.mates.index.get, { mateId: mateId as Id<"mates"> });
  const router = useRouter();
  const [card, setCard] = useState(false);
  return (
    <>
      <Stack.Screen
        options={{ title: mate?.name ?? "", headerTitle: mate ? () => <HeaderMate mate={mate} onPress={() => setCard(true)} /> : undefined }}
      />
      {mate ? (
        <MateSheet
          mate={mate}
          open={card}
          onClose={() => setCard(false)}
          onDeleted={() => {
            setCard(false);
            router.back();
          }}
        />
      ) : null}
      {mate ? (
        <Chat key={mate._id} mate={mate} />
      ) : (
        <View style={[styles.center, { backgroundColor: theme.background }]}>
          {mate === undefined ? (
            <ActivityIndicator color={theme.inkFaint} />
          ) : (
            <Text style={[styles.gone, { color: theme.inkSoft }]}>This mate is no longer here.</Text>
          )}
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: space.xxl },
  foot: { paddingHorizontal: space.md, paddingTop: space.sm, gap: space.sm },
  headerMate: { flexDirection: "row", alignItems: "center", gap: space.sm, height: 40, maxWidth: 240, paddingLeft: space.sm, paddingRight: 14, borderRadius: 20 },
  headerName: { flexShrink: 1, fontFamily: font.medium, fontSize: 16 },
  welcome: { marginTop: space.lg, fontFamily: font.medium, fontSize: 20, textAlign: "center" },
  suggestions: { marginTop: space.xl, alignItems: "center", gap: space.sm },
  suggestion: { borderRadius: radius.pill, paddingHorizontal: 16, paddingVertical: 10 },
  suggestionText: { fontFamily: font.regular, fontSize: 15 },
  gone: { fontFamily: font.regular, fontSize: 15 },
});
