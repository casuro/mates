import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Keyboard, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useConvex, useMutation } from "convex/react";
import { useRouter } from "expo-router";
// One icon at a time; the types for these paths come from tsconfig.json.
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import { Button } from "@/components/button";
import { Sheet } from "@/components/models/sheet";
import { scopeName } from "@/lib/channels";
import { api } from "@/lib/convex";
import { refusalOf } from "@/lib/refusal";
import { font, radius, space, useTheme } from "@/lib/theme";
import { decisionOf, doneWords, goneWords, levelOf, timeLeft, titleOf, whereOf, type Answer } from "./request";
import { useNow, type Request } from "./use-approvals";

// What a mate waits on its owner for, above the message box of its chat
// (the web's mate-approvals.tsx). The newest is answered right there when
// all of it fits; what does not fit is answered in a sheet, under the whole
// of it. A yes is never offered beside words that are cut off.

/** A request that just appeared, or took another's place, takes no press: it was meant for what was there before. */
const PAUSE_MS = 600;
/** How long the outcome of an answer stays. */
const SAID_MS = 6_000;
/** The part of the screen a request may take in the chat, its buttons not counted. */
const PART = 0.4;

type Answering = {
  busy: string | null;
  errors: Record<string, string>;
  answer(request: Request, given: Answer): void;
};

function useAnswering(requests: Request[], layout: string): Answering & { said: string | null } {
  const decide = useMutation(api.mates.approvals.decide);
  const convex = useConvex();
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [said, setSaid] = useState<string | null>(null);
  const answered = useRef(new Set<string>());
  const sending = useRef(false);
  const before = useRef<Request[]>([]);

  const say = useCallback((words: string) => {
    setSaid(words);
    AccessibilityInfo.announceForAccessibility(words);
  }, []);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);

  // One that goes without an answer from here: from the web, or out of time.
  useEffect(() => {
    const gone = before.current.find(
      (was) => !answered.current.has(was.approvalId) && !requests.some((request) => request.approvalId === was.approvalId),
    );
    before.current = requests;
    if (gone) say(goneWords(gone, Date.now()));
  }, [requests, say]);

  const steady = useRef(false);
  const shown = `${layout}:${requests.map((request) => request.approvalId).join()}`;
  useEffect(() => {
    steady.current = false;
    const timer = setTimeout(() => {
      steady.current = true;
    }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  const answer = async (request: Request, given: Answer) => {
    if (sending.current || !steady.current) return;
    const id = request.approvalId;
    // Convex would keep the answer and send it whenever there is a connection again.
    if (!convex.connectionState().isWebSocketConnected) {
      setErrors({ [id]: "No connection. Try again." });
      return;
    }
    sending.current = true;
    answered.current.add(id);
    setBusy(id);
    setErrors({});
    try {
      await decide({ approvalId: id, ...decisionOf(given) });
      say(doneWords(request, given));
    } catch (error) {
      const words = refusalOf(error, "Could not answer. Try again.");
      if (before.current.some((now) => now.approvalId === id)) {
        answered.current.delete(id);
        setErrors({ [id]: words });
        AccessibilityInfo.announceForAccessibility(words);
      } else say(words);
    } finally {
      sending.current = false;
      setBusy(null);
    }
  };
  return { busy, errors, said, answer: (request, given) => void answer(request, given) };
}

/** Everything a request says; `brief` keeps its title and the start of its words. */
function Words({ request, now, brief = false, onChannel }: { request: Request; now: number; brief?: boolean; onChannel(): void }) {
  const theme = useTheme();
  const mate = request.mateName || "Your mate";
  const scope = scopeName(request.scope);
  const small = [styles.small, { color: theme.inkSoft }];
  return (
    <>
      <View>
        <Text style={[styles.title, { color: theme.ink }]}>{titleOf(request, scope)}</Text>
        {request.outsideAgent ? null : <Text style={small}>{levelOf(request.scope, scope, request.level)}</Text>}
        <Text style={small}>{timeLeft(request.expiresAt, now)}</Text>
      </View>
      <View>
        {request.outsideAgent ? null : <Text style={small}>What {mate} would share</Text>}
        <Text selectable={!brief} numberOfLines={brief ? 3 : undefined} style={[styles.value, { color: theme.ink }]}>
          {request.detail}
        </Text>
      </View>
      {request.outsideAgent || brief ? null : (
        <View>
          {request.ability ? (
            <Text selectable style={small}>
              To run: {request.ability}
              {request.argKeys.length ? ` with ${request.argKeys.join(", ")}` : ""}
            </Text>
          ) : null}
          {request.channelId ? (
            <Pressable accessibilityRole="link" onPress={onChannel} style={styles.where}>
              <Text style={small}>
                Where: <Text style={[styles.link, { color: theme.ink }]}>{whereOf(request)}</Text>
              </Text>
            </Pressable>
          ) : null}
          <Text style={small}>
            If approved: {mate} can share your {scope} at this level with {request.requesterName} in that channel for a day. Declining tells it not to.
          </Text>
        </View>
      )}
    </>
  );
}

/** The answers to a request, under its words. `onRead` when those are cut: the way to all of them in place of a yes. */
function Answers({ request, answering, ready = true, onRead }: { request: Request; answering: Answering; ready?: boolean; onRead?(): void }) {
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  const [always, setAlways] = useState(false);
  const { busy, errors, answer } = answering;
  const agent = request.outsideAgent;
  const mayAlways = Boolean(agent) && !request.outsideAgentAutoSend;
  const mine = busy === request.approvalId;
  const off = busy !== null || !ready;
  const error = errors[request.approvalId];
  const given: Answer = mayAlways && always ? "always" : "approved";
  return (
    <View style={styles.answers}>
      {error ? (
        <Text accessibilityRole="alert" style={[styles.small, { color: theme.danger }]}>
          {error}
        </Text>
      ) : null}
      {mayAlways && !onRead ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: always, disabled: off }}
          disabled={off}
          onPress={() => setAlways(!always)}
          style={styles.always}>
          <View style={[styles.box, { borderColor: always ? theme.ink : theme.inkFaint, backgroundColor: always ? theme.ink : "transparent" }]}>
            {always ? <CheckIcon size={13} color={theme.onInk} weight="bold" /> : null}
          </View>
          <Text style={[styles.alwaysText, { color: theme.inkSoft }]}>Always allow tasks to {agent}</Text>
        </Pressable>
      ) : null}
      <View style={fontScale > 1.3 ? styles.stacked : styles.buttons}>
        <View style={fontScale > 1.3 ? undefined : styles.button}>
          <Button kind="quiet" label={agent ? "Don't send" : "Decline"} disabled={off} onPress={() => answer(request, "denied")} />
        </View>
        <View style={fontScale > 1.3 ? undefined : styles.button}>
          {onRead ? (
            <Button label="Read it all" disabled={busy !== null} onPress={onRead} />
          ) : (
            <Button
              label={!agent ? "Approve" : given === "always" ? "Always allow" : "Allow once"}
              busy={mine}
              disabled={off}
              onPress={() => answer(request, given)}
            />
          )}
        </View>
      </View>
    </View>
  );
}

/** The newest request, in the chat. Its height is what decides whether it is answered here. */
function Card({ request, now, cap, answering, onRead, onChannel }: { request: Request; now: number; cap: number; answering: Answering; onRead(): void; onChannel(): void }) {
  const theme = useTheme();
  // Once too tall it stays so: the short form always fits.
  const [fits, setFits] = useState<boolean | null>(null);
  return (
    <View style={[styles.card, { backgroundColor: theme.muted }]}>
      <ScrollView
        alwaysBounceVertical={false}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={(_width, height) => setFits((was) => (was === false ? false : height <= cap))}
        style={{ maxHeight: cap }}
        contentContainerStyle={styles.words}>
        <Words request={request} now={now} brief={fits === false} onChannel={onChannel} />
      </ScrollView>
      <Answers request={request} answering={answering} ready={fits !== null} onRead={fits === false ? onRead : undefined} />
    </View>
  );
}

/** `compact` while the keyboard is up: one line, which opens the sheet. */
export function ChatApprovals({ requests, compact }: { requests: Request[]; compact: boolean }) {
  const theme = useTheme();
  const router = useRouter();
  const now = useNow();
  const { height, width, fontScale } = useWindowDimensions();
  // Which requests the sheet was opened for: it closes with the last of them.
  const [reading, setReading] = useState<string[]>([]);
  const open = requests.some((request) => reading.includes(request.approvalId));
  const answering = useAnswering(requests, `${open}:${compact}`);
  const cap = Math.round(height * PART);

  const read = () => {
    Keyboard.dismiss();
    setReading(requests.map((request) => request.approvalId));
  };
  const toChannel = (request: Request) => {
    if (!request.channelId) return;
    setReading([]);
    router.push({ pathname: "/channel/[channelId]", params: { channelId: request.channelId } });
  };

  const said = answering.said ? <Text style={[styles.said, { color: theme.inkSoft }]}>{answering.said}</Text> : null;
  const first = requests[0];
  const rest = compact ? requests.length : requests.length - 1;
  if (!first) return said;
  return (
    <View accessibilityLabel="Waiting on you" style={styles.all}>
      {open ? null : said}
      {compact ? null : (
        <Card
          key={`${first.approvalId}:${width}:${cap}:${fontScale}`}
          request={first}
          now={now}
          cap={cap}
          answering={answering}
          onRead={read}
          onChannel={() => toChannel(first)}
        />
      )}
      {rest > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={read}
          style={({ pressed }) => [styles.more, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
          <Text style={[styles.moreText, { color: theme.ink }]}>{compact ? `Waiting on you: ${rest}` : `${rest} more waiting on you`}</Text>
          <CaretRightIcon size={14} color={theme.inkSoft} />
        </Pressable>
      ) : null}
      <Sheet open={open} title="Waiting on you" onClose={() => setReading([])}>
        <View style={styles.all}>
          {said}
          {requests.map((request) => (
            <View key={request.approvalId} style={[styles.card, { backgroundColor: theme.muted }]}>
              <Words request={request} now={now} onChannel={() => toChannel(request)} />
              <Answers request={request} answering={answering} />
            </View>
          ))}
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  all: { gap: space.sm },
  card: { borderRadius: radius.card - 4, padding: space.lg, gap: space.md },
  words: { gap: space.md },
  title: { fontFamily: font.medium, fontSize: 16, lineHeight: 22 },
  value: { fontFamily: font.regular, fontSize: 15, lineHeight: 21 },
  small: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  where: { minHeight: 44, justifyContent: "center" },
  link: { textDecorationLine: "underline" },
  answers: { gap: space.sm },
  buttons: { flexDirection: "row", gap: space.sm },
  stacked: { gap: space.sm },
  button: { flex: 1 },
  always: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 44 },
  box: { width: 20, height: 20, borderRadius: 6, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  alwaysText: { flex: 1, fontFamily: font.regular, fontSize: 14, lineHeight: 19 },
  more: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 44, borderRadius: radius.md, paddingHorizontal: space.lg },
  moreText: { flex: 1, fontFamily: font.medium, fontSize: 14 },
  said: { fontFamily: font.regular, fontSize: 14, lineHeight: 19, paddingHorizontal: space.sm },
});
