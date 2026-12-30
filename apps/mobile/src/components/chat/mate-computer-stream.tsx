import { useEffect, useReducer, useRef, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import {
  CONNECT_TIMEOUT_MS,
  mayLoad,
  PAGE_SCRIPT,
  REST_SCRIPT,
  RETRY_DELAYS_MS,
  streamAfter,
  streamMounted,
  viewOnlyAddress,
  type Stream,
  type StreamEvent,
} from "@/lib/mate-computer";

// The live picture of a mate's screen: E2B's noVNC page with everything but
// the picture hidden, to look at only. What it does as the connection comes
// and goes is lib/mate-computer.ts; this runs its clock and draws the page.

/** The connection to one address: dropped in the background, and for good once `over`. */
export function useStream(streamUrl: string, over: boolean): { stream: Stream; send(event: StreamEvent): void } {
  const [stream, send] = useReducer(streamAfter, null, (): Stream => ({
    phase: over ? "gone" : AppState.currentState === "background" ? "away" : "connecting",
    drops: 0,
    page: 0,
  }));

  // A new address, or the mate back at work, starts afresh.
  const [was, setWas] = useState({ streamUrl, over });
  if (was.streamUrl !== streamUrl || was.over !== over) {
    setWas({ streamUrl, over });
    send(over ? "end" : "again");
    // A call keeps the app running in the background.
    if (AppState.currentState === "background") send("away");
  }

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") send("away");
      else if (state === "active") send("back");
    });
    return () => subscription.remove();
  }, []);

  const { phase, drops, page } = stream;
  useEffect(() => {
    if (phase !== "connecting" && phase !== "waiting") return;
    const timer =
      phase === "waiting"
        ? setTimeout(() => send("retry"), RETRY_DELAYS_MS[drops])
        : setTimeout(() => send("drop"), CONNECT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [phase, drops, page]);

  return { stream, send };
}

/** Fills the box it is given; shows nothing until there is a picture. */
export function StreamView({
  streamUrl,
  stream,
  send,
  small = false,
}: {
  streamUrl: string;
  stream: Stream;
  send(event: StreamEvent): void;
  small?: boolean;
}) {
  const page = useRef<WebView<object>>(null);
  const { phase } = stream;
  useEffect(() => {
    if (phase === "ended") page.current?.injectJavaScript(REST_SCRIPT);
  }, [phase]);

  const address = viewOnlyAddress(streamUrl, small);
  if (!address || !streamMounted(stream)) return null;
  return (
    // No touch reaches the page, and nothing in it is read out or focused.
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, phase === "connecting" && styles.unseen]}>
      {/* The library's own default for its props' type refuses every prop. */}
      <WebView<object>
        key={stream.page}
        ref={page}
        source={{ uri: address.uri }}
        // Everything is let through to the check below: what this list
        // refuses, the library opens in Safari.
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={({ url }) => mayLoad(url, address.host)}
        onOpenWindow={() => undefined}
        javaScriptCanOpenWindowsAutomatically={false}
        incognito
        sharedCookiesEnabled={false}
        thirdPartyCookiesEnabled={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        mediaCapturePermissionGrantType="deny"
        webviewDebuggingEnabled={false}
        injectedJavaScriptBeforeContentLoaded={PAGE_SCRIPT}
        onMessage={({ nativeEvent }) => {
          if (nativeEvent.data === "live") send("live");
          else if (nativeEvent.data === "dropped") send("drop");
        }}
        // Handled without a word: what these carry names the address.
        onError={() => send("drop")}
        onHttpError={() => send("drop")}
        // The page's process was ended for memory, its picture with it.
        onContentProcessDidTerminate={() => send("drop")}
        renderError={() => <View />}
        scrollEnabled={false}
        bounces={false}
        textInteractionEnabled={false}
        allowsLinkPreview={false}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        style={styles.page}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  unseen: { opacity: 0 },
  page: { flex: 1, backgroundColor: "transparent" },
});
