import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, AppState, Linking, StyleSheet, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { readInvite, type Invite } from "../../../web/src/lib/phone-link/protocol";
import { Button } from "@/components/button";
import { ScreenBar } from "@/components/screen-bar";
import { useAuth } from "@/lib/auth";
import { connect, placeName, useConnection } from "@/lib/connection";
import { samePlace } from "@/lib/connection-core";
import type { MacConnection } from "@/lib/connection-types";
import { screenFor } from "@/lib/deep-links";
import { font, radius, space, useTheme } from "@/lib/theme";
import { useArrived, useDone } from "@/lib/use-done";
import { forgetConsent, linkTo, newKey, savedKey, saveKey } from "@/mac/device";
import type { LinkState } from "@/mac/link";
import { OFFLINE_HINT } from "@/mac/status";

// Connecting to the Mates app on the person's own Mac: the code on its
// screen, read here or with the iPhone's own camera, which opens this screen
// by a link (mates://mac?…). A code only says where a Mac is. Whoever made
// it, nothing is connected and no place is left before the person has
// pressed here, and then said yes on the Mac.

export default function ConnectMac() {
  const { invite } = useLocalSearchParams<{ invite?: string }>();
  const done = useDone();
  const theme = useTheme();
  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <ScreenBar title="Your Mac" onClose={done} />
      {/* Another link while this is open starts it over. */}
      <Connecting key={invite ?? ""} given={invite ?? ""} />
    </View>
  );
}

function Connecting({ given }: { given: string }) {
  const [invite, setInvite] = useState(() => readInvite(given));
  const [agreed, setAgreed] = useState(false);
  const again = () => {
    setAgreed(false);
    setInvite(null);
  };
  if (!invite) return <Scan broken={given !== ""} onInvite={setInvite} />;
  if (!agreed) return <Ask invite={invite} onYes={() => setAgreed(true)} onNo={again} />;
  return <Pair invite={invite} onAgain={again} />;
}

function Page({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <>
      <View style={styles.page}>
        <Text accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>
          {title}
        </Text>
        {children}
      </View>
      <View style={[styles.actions, { paddingBottom: insets.bottom + space.lg }]}>{actions}</View>
    </>
  );
}

function Body({ children, tone = "soft" }: { children: ReactNode; tone?: "soft" | "ink" | "danger" }) {
  const theme = useTheme();
  return (
    <Text accessibilityRole={tone === "danger" ? "alert" : undefined} style={[styles.body, { color: tone === "soft" ? theme.inkSoft : tone === "ink" ? theme.ink : theme.danger }]}>
      {children}
    </Text>
  );
}

function Scan({ broken, onInvite }: { /** It was opened by a link that is not whole. */ broken: boolean; onInvite(invite: Invite): void }) {
  const theme = useTheme();
  const router = useRouter();
  const [permission, ask, lookAgain] = useCameraPermissions();
  const [other, setOther] = useState(false);
  // The camera tells of the same code many times a second.
  const found = useRef(false);

  // Back from the iPhone's Settings, where it may have been allowed.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void lookAgain().catch(() => undefined);
    });
    return () => subscription.remove();
  }, [lookAgain]);

  const how = <Body>On your Mac, open Mates and go to Settings, then iPhone. Turn it on there, and a code shows up.</Body>;
  if (!permission) return <Page title="Scan the code on your Mac">{how}</Page>;
  if (!permission.granted) {
    return (
      <Page
        title="Scan the code on your Mac"
        actions={
          permission.canAskAgain ? (
            <Button label="Continue" onPress={() => void ask().catch(() => undefined)} />
          ) : (
            <Button label="Open Settings" kind="quiet" onPress={() => void Linking.openSettings()} />
          )
        }>
        {how}
        <Body>
          {permission.canAskAgain
            ? "Mates uses the camera to read that code, and for nothing else."
            : "Mates may not use the camera. Open the iPhone's own Camera app instead, point it at the code, and tap the link that shows up."}
        </Body>
      </Page>
    );
  }
  return (
    <Page title="Scan the code on your Mac">
      {how}
      <View style={[styles.camera, { backgroundColor: theme.muted }]}>
        <CameraView
          accessibilityLabel="Camera, looking for the code"
          style={styles.fill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={({ data }) => {
            if (found.current) return;
            const invite = readInvite(data);
            if (!invite) {
              // The code of somebody's server is for the other screen, which asks as this one does.
              const to = screenFor(data);
              if (to.startsWith("/use-server")) {
                found.current = true;
                router.replace(to as Href);
                return;
              }
              setOther(true);
              return;
            }
            found.current = true;
            onInvite(invite);
          }}
        />
      </View>
      {other || broken ? <Body tone="danger">That is not a code from Mates on your Mac. Scan the one under Settings, iPhone.</Body> : null}
    </Page>
  );
}

const placeOf = ({ name, hosts, port, key }: Invite): MacConnection => ({ kind: "mac", name, hosts, port, key });

function Ask({ invite, onYes, onNo }: { invite: Invite; onYes(): void; onNo(): void }) {
  const { connection } = useConnection();
  const { person } = useAuth();
  // Where the phone is now: a Mac, or a place somebody is signed in to.
  const leaves = connection && (connection.kind === "mac" || person) && !samePlace(connection, placeOf(invite)) ? connection : null;
  return (
    <Page
      title={`Connect to ${invite.name}?`}
      actions={
        <>
          <Button label={leaves ? `Leave ${placeName(leaves)} and connect` : "Connect"} onPress={onYes} />
          <Button label="Scan another code" kind="quiet" onPress={onNo} />
        </>
      }>
      <Body>Connect only to your own Mac. What you write here goes to it encrypted, and your mates there do the work.</Body>
      {leaves ? <Body tone="ink">{`This iPhone is connected to ${placeName(leaves)} now. It leaves there once your Mac allows it, and you can connect again later.`}</Body> : null}
    </Page>
  );
}

const REFUSED = {
  code: ["This code does not work any more", "A code works once and for a few minutes. Show a new one on your Mac under Settings, iPhone."],
  denied: ["Your Mac did not allow this iPhone", "If that was not meant, show a new code on your Mac and press Allow there."],
  removed: ["This iPhone was removed on your Mac", "Show a new code on your Mac under Settings, iPhone."],
} as const;

function Pair({ invite, onAgain }: { invite: Invite; onAgain(): void }) {
  const theme = useTheme();
  const arrived = useArrived();
  const [link, setLink] = useState<LinkState>({ at: "connecting" });
  const [name, setName] = useState(invite.name);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const wake = useRef<(() => void) | null>(null);

  useEffect(() => {
    // A Mac this phone knows already goes on knowing it by the same key.
    const own = savedKey(invite.key) ?? newKey();
    let called = invite.name;
    let left = false;
    const finish = async () => {
      made.close();
      try {
        await connect({ ...placeOf(invite), name: called }, async () => {
          // Each pairing asks anew where what is written may go (mac/ai-notice.tsx).
          await forgetConsent(invite.key);
          await saveKey(invite.key, own);
        });
        // Somebody who went back meanwhile is where they want to be.
        if (!left) arrived();
      } catch {
        if (!left) setFailed(true);
      }
    };
    const made = linkTo(invite, own, {
      code: invite.code,
      onFound: (_host, itsName) => {
        called = itsName || invite.name;
        setName(called);
      },
      onNews: () => undefined,
      onState: (state) => {
        setLink(state);
        if (state.at === "ready") void finish();
      },
    });
    wake.current = made.wake;
    // The phone may sleep while its owner walks to the Mac.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") made.wake();
    });
    return () => {
      left = true;
      wake.current = null;
      subscription.remove();
      made.close();
    };
  }, [invite, arrived, tries]);

  const scan = <Button label="Scan a new code" onPress={onAgain} />;
  if (failed) {
    return (
      <Page
        title="Not connected"
        actions={
          <Button
            label="Try again"
            onPress={() => {
              setFailed(false);
              setLink({ at: "connecting" });
              setTries(tries + 1);
            }}
          />
        }>
        <Body>Your Mac allowed this iPhone, but the iPhone could not keep its key. Try again.</Body>
      </Page>
    );
  }
  if (link.at === "refused") {
    const [title, body] = REFUSED[link.why];
    return (
      <Page title={title} actions={scan}>
        <Body>{body}</Body>
      </Page>
    );
  }
  if (link.at === "version") {
    return (
      <Page title={link.update === "mac" ? "Update Mates on your Mac" : "Update Mates on this iPhone"} actions={<Button label="Try again" onPress={() => wake.current?.()} />}>
        <Body>{link.update === "mac" ? "Your Mac has an older version that this iPhone cannot talk to." : "Your Mac has a newer version that this one cannot talk to."}</Body>
      </Page>
    );
  }
  if (link.at === "offline") {
    return (
      <Page title={`${name} was not found`} actions={<><Button label="Try again" onPress={() => wake.current?.()} /><Button label="Scan a new code" kind="quiet" onPress={onAgain} /></>}>
        <Body>{OFFLINE_HINT}</Body>
        <Body>
          If this iPhone asked whether Mates may find devices on your network, it has to be allowed.{" "}
          <Text accessibilityRole="link" onPress={() => void Linking.openSettings()} style={[styles.link, { color: theme.ink }]}>
            Open Settings
          </Text>
        </Body>
      </Page>
    );
  }
  return (
    <Page title={link.at === "waiting" ? "Allow this iPhone on your Mac" : `Connecting to ${name}…`}>
      {link.at === "waiting" ? <Body>{name} asks whether this iPhone may connect. Press Allow there.</Body> : null}
      <ActivityIndicator color={theme.inkFaint} style={styles.busy} />
    </Page>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  page: { flex: 1, gap: space.md, paddingHorizontal: space.xxl, paddingVertical: space.xl },
  title: { fontFamily: font.display, fontSize: 30, lineHeight: 35, letterSpacing: -0.8 },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  link: { textDecorationLine: "underline" },
  camera: { flex: 1, maxHeight: 420, borderRadius: radius.card, overflow: "hidden", marginTop: space.sm },
  busy: { marginTop: space.xl },
  actions: { gap: space.md, paddingHorizontal: space.xxl, paddingTop: space.md },
});
