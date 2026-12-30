import { useEffect, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { FlueConversationMessage } from "@flue/react";
import { useQuery } from "convex/react";
import { useIsFocused } from "expo-router";
// One icon at a time; the types for these paths come from tsconfig.json.
import { DesktopIcon } from "phosphor-react-native/src/icons/Desktop";
import { ComputerSheetBody } from "@/components/chat/mate-computer-sheet";
import { StreamView, useStream } from "@/components/chat/mate-computer-stream";
import { useWatching, watchComputer } from "@/components/chat/mate-computer-watching";
import { api, type Doc } from "@/lib/convex";
import { computerUse, viewOnlyAddress, watchable, type ComputerApp } from "@/lib/mate-computer";
import { radius, useTheme } from "@/lib/theme";

// Watching a mate work on its computer (the web's Screen tab,
// apps/web/src/components/mates/mate-screen.tsx, to look at only): a small
// live picture over the message box, and a sheet with a big one. One is
// connected at a time, and neither while the app is in the background.

/** What there is to watch of a mate at work: its screen's address and what it has in hand there, or null when nothing is on. */
export type MateComputer = { streamUrl: string; app?: ComputerApp };

/**
 * The mate's screen, while it works on it. `messages` say whether this turn
 * uses the computer at all; without them, a computer left on by an earlier
 * turn counts too.
 */
export function useMateComputer(
  mate: Doc<"mates">,
  busy: boolean,
  messages?: readonly FlueConversationMessage[],
): MateComputer | null {
  // Held for as long as the mate is busy: a message sent while it works
  // begins a turn that has not said anything yet.
  const said = busy ? (messages ? computerUse(messages) : { on: true }) : { on: false };
  const [use, setUse] = useState(said ?? { on: false });
  if (said && (said.on !== use.on || said.app !== use.app)) setUse(said);

  const streamUrl = mate.screen?.streamUrl;
  const on = (said ?? use).on && streamUrl !== undefined;
  const workspace = useQuery(api.mates.workspace.getMine, on ? { organizationId: mate.organizationId } : "skip");
  const [watched, setWatched] = useState<string | null>(null);
  const address = on ? watchable(workspace, streamUrl, watched) : null;
  if (address !== watched) setWatched(address);

  if (!address || !viewOnlyAddress(address)) return null;
  return { streamUrl: address, app: (said ?? use).app };
}

/** The small live picture over the message box; tapped, it opens the big one. */
export function ComputerPreview({ mate, computer }: { mate: Doc<"mates">; computer: MateComputer; status: string }): ReactNode {
  const theme = useTheme();
  const watching = useWatching(mate._id);
  const focused = useIsFocused();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${mate.name}'s computer`}
      accessibilityHint="Opens the live screen"
      onPress={() => watchComputer(mate._id)}
      style={({ pressed }) => [
        styles.preview,
        { backgroundColor: theme.background, borderColor: theme.hairline },
        pressed && styles.pressed,
      ]}>
      <DesktopIcon size={20} color={theme.inkFaint} />
      {watching || !focused ? null : <SmallPicture streamUrl={computer.streamUrl} />}
    </Pressable>
  );
}

function SmallPicture({ streamUrl }: { streamUrl: string }) {
  const { stream, send } = useStream(streamUrl, false);
  return (
    <View pointerEvents="none" style={styles.picture}>
      <StreamView streamUrl={streamUrl} stream={stream} send={send} small />
    </View>
  );
}

/**
 * The big picture, in a sheet over the chat. Placed once by the chat screen,
 * always, and not beside the small one: it stays up, with its last picture,
 * when the mate finishes and the small one goes.
 */
export function ComputerSheet({ mate, computer, status }: { mate: Doc<"mates">; computer: MateComputer | null; status: string }): ReactNode {
  const open = useWatching(mate._id);
  // Leaving the chat closes it.
  useEffect(() => () => watchComputer(null), []);
  return <ComputerSheetBody name={mate.name} open={open} computer={computer} status={status} onClose={() => watchComputer(null)} />;
}

const styles = StyleSheet.create({
  preview: {
    width: 84,
    height: 52,
    borderRadius: radius.sm,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { opacity: 0.7 },
  // The screen is 16:10, a hair taller than the box at this width: the
  // picture runs past its top and bottom rather than leaving a gap beside.
  picture: { position: "absolute", left: 0, right: 0, top: -1, bottom: -1 },
});
