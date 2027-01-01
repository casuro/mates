import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { ActivityIndicator, AppState, Keyboard, KeyboardAvoidingView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import type { PhoneMate } from "../../../../../web/src/lib/phone-link/protocol";
import { Notice } from "@/components/chat/composer";
import { Glass } from "@/components/glass";
import { HeaderFade } from "@/components/header-fade";
import { MateMascot } from "@/components/mate-mascot";
import { setChatInView } from "@/lib/chat-in-view";
import type { PickedImage } from "@/lib/attachments";
import { font, space, useTheme } from "@/lib/theme";
import { useThrottledValue } from "@/lib/use-throttled-value";
import { arrived, NO_CHAT, openNeeds, rowsOf } from "@/mac/chats";
import { MacComposer } from "@/mac/composer";
import { draftOf, keepDraft } from "@/mac/drafts";
import { faceOf } from "@/mac/face";
import { AskError } from "@/mac/link";
import { MacModelSheet } from "@/mac/model-sheet";
import { NeedCard } from "@/mac/need-card";
import { pickPhotos } from "@/mac/photos";
import { useMac, useMacPart } from "@/mac/provider";
import { MacStatus } from "@/mac/status";
import { MacThread } from "@/mac/thread";

// A chat with a mate on the person's Mac: what was said there, live while
// the Mac is there and still readable while it is not. What the mate waits
// for is answered right above the message box.

/** The person has this chat on the screen: the Mac keeps its notifications to itself, and what is new in it is read. */
function useInView(mateId: string) {
  const mac = useMac();
  useFocusEffect(
    useCallback(() => {
      const show = () => {
        setChatInView(mateId);
        mac.inView(mateId);
        mac.open(mateId);
      };
      const leave = () => {
        setChatInView(null);
        mac.inView(null);
      };
      if (AppState.currentState !== "background") show();
      else mac.open(mateId);
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") show();
        else if (state === "background") leave();
      });
      return () => {
        subscription.remove();
        leave();
      };
    }, [mac, mateId]),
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

const wordsOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Try again.");

function Chat({ mate }: { mate: PhoneMate }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const mac = useMac();
  const mateId = mate.id;
  useInView(mateId);
  const here = useMacPart((now) => now.here);
  const state = useMacPart((now) => now.state);
  const chat = useMacPart((now) => now.chats[mateId]) ?? NO_CHAT;
  const working = here && mate.status === "working";
  const needs = useMemo(() => (here && state ? openNeeds(state).filter(({ need }) => need.mateId === mateId) : []), [here, state, mateId]);

  // A reply that is being written changes many times a second.
  const items = useThrottledValue(chat.items, 200);
  const rows = useMemo(() => rowsOf(items), [items]);

  const [text, setText] = useState(() => draftOf(mateId));
  const type = useCallback(
    (next: string) => {
      setText(next);
      keepDraft(mateId, next);
    },
    [mateId],
  );
  const [photos, setPhotos] = useState<readonly PickedImage[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sends, setSends] = useState(0);
  const [sending, setSending] = useState(false);
  // One whose sending was cut off: it stays in the box, unless it turns up in the chat after all.
  const [unsure, setUnsure] = useState<{ text: string; photos: readonly PickedImage[]; before: ReadonlySet<string> } | null>(null);
  if (unsure && chat.fresh && arrived(chat.items, unsure.text, unsure.before, unsure.photos.length)) {
    setUnsure(null);
    setError(null);
    if (text.trim() === unsure.text) setText("");
    setPhotos((now) => now.filter((photo) => !unsure.photos.includes(photo)));
  }
  // The box is written down as it is, also when it was emptied just now.
  useEffect(() => keepDraft(mateId, text), [mateId, text]);

  const send = async () => {
    const words = text.trim();
    if ((!words && !photos.length) || sending || attaching) return;
    const before = new Set(chat.items.map((item) => item.id));
    setSending(true);
    setError(null);
    setUnsure(null);
    setSends((count) => count + 1);
    try {
      await mac.send(mateId, words, photos.map((photo) => photo.data));
      // What was typed since stays.
      setText((now) => (now.trim() === words ? "" : now));
      setPhotos((now) => now.filter((photo) => !photos.includes(photo)));
    } catch (failure) {
      setError(wordsOf(failure));
      if (failure instanceof AskError && (failure.why === "lost" || failure.why === "slow")) setUnsure({ text: words, photos, before });
    } finally {
      setSending(false);
    }
  };
  const attach = async () => {
    setError(null);
    setAttaching(true);
    try {
      const picked = await pickPhotos(photos.length);
      setPhotos((now) => [...now, ...picked]);
    } catch {
      setError("That photo could not be attached. Try another.");
    } finally {
      setAttaching(false);
    }
  };
  const stop = () => {
    setError(null);
    mac.stop(mateId).catch((failure: unknown) => setError(wordsOf(failure)));
  };

  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadOlder = useCallback(() => {
    setLoadingOlder(true);
    mac
      .older(mateId)
      .catch(() => undefined)
      .finally(() => setLoadingOlder(false));
  }, [mac, mateId]);

  const keyboardUp = useKeyboardUp();
  // Where this view starts on the screen, below the header: what the
  // keyboard has to be measured against.
  const box = useRef<ComponentRef<typeof View>>(null);
  const [top, setTop] = useState(0);
  const measure = useCallback(() => {
    box.current?.measureInWindow((_x, y) => setTop(y));
  }, []);

  return (
    <View ref={box} onLayout={measure} style={[styles.screen, { backgroundColor: theme.background }]}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={top} style={styles.screen}>
        {rows.length ? (
          <MacThread
            rows={rows}
            mateId={mateId}
            mateName={mate.name}
            sends={sends}
            hasOlder={here && chat.fresh && chat.hasOlder}
            loadingOlder={loadingOlder}
            loadOlder={loadOlder}
          />
        ) : (
          <View style={styles.center}>
            {here && !chat.fresh ? (
              <ActivityIndicator color={theme.inkFaint} />
            ) : (
              <>
                <MateMascot id={mate.id} name={mate.name} shape={faceOf(mate)} size={88} />
                <Text style={[styles.welcome, { color: theme.ink }]}>
                  {here ? `Tell ${mate.name} what to do` : "This chat is on your Mac. It shows up here once your Mac is back."}
                </Text>
              </>
            )}
          </View>
        )}

        <View style={[styles.foot, { paddingBottom: keyboardUp ? space.sm : Math.max(insets.bottom, space.md) }]}>
          <MacStatus />
          {needs.map(({ need }) => (
            <NeedCard key={need.id} need={need} mate={mate} />
          ))}
          {here && mate.problem ? <Notice tone="warning">{mate.problem}</Notice> : null}
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <MacComposer
            mate={mate}
            text={text}
            onText={type}
            photos={photos}
            attaching={attaching}
            onAttach={() => void attach()}
            onRemovePhoto={(uri) => setPhotos((now) => now.filter((photo) => photo.uri !== uri))}
            onPickModel={() => {
              Keyboard.dismiss();
              setChoosing(true);
            }}
            working={working}
            sending={sending}
            disabled={!here || mate.problem !== null}
            onSend={() => void send()}
            onStop={stop}
          />
        </View>
        <MacModelSheet mate={mate} open={choosing} onClose={() => setChoosing(false)} />
        <HeaderFade />
      </KeyboardAvoidingView>
    </View>
  );
}

function HeaderMate({ mate }: { mate: PhoneMate }) {
  const theme = useTheme();
  return (
    <Glass style={styles.headerMate}>
      <MateMascot id={mate.id} name={mate.name} shape={faceOf(mate)} size={26} />
      <Text numberOfLines={1} style={[styles.headerName, { color: theme.ink }]}>
        {mate.name}
      </Text>
    </Glass>
  );
}

export default function MacMateChat() {
  const theme = useTheme();
  const { mateId } = useLocalSearchParams<{ mateId: string }>();
  const state = useMacPart((now) => now.state);
  const link = useMacPart((now) => now.link.at);
  const mate = state?.mates.find((one) => one.id === mateId);
  return (
    <>
      <Stack.Screen options={{ title: mate?.name ?? "", headerTitle: mate ? () => <HeaderMate mate={mate} /> : undefined }} />
      {mate ? (
        <Chat key={mate.id} mate={mate} />
      ) : (
        <View style={[styles.center, { backgroundColor: theme.background }]}>
          {state && link === "ready" ? (
            <Text style={[styles.gone, { color: theme.inkSoft }]}>This mate is no longer on your Mac.</Text>
          ) : link === "ready" || link === "connecting" ? (
            <ActivityIndicator color={theme.inkFaint} />
          ) : (
            <MacStatus />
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
  welcome: { marginTop: space.lg, fontFamily: font.medium, fontSize: 20, lineHeight: 26, textAlign: "center" },
  gone: { fontFamily: font.regular, fontSize: 15 },
});
