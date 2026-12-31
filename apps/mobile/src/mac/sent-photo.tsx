import { useEffect, useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text } from "react-native";
import { font, space, useTheme } from "@/lib/theme";
import { useMac, useMacPart } from "./provider";

// A photo in a chat on the Mac. It lies in the mate's folder there, and is
// asked for when it is first drawn.

/** The last ones seen, so that scrolling does not ask again. */
const KEPT = 12;
const kept = new Map<string, string>();
const keep = (key: string, uri: string) => {
  kept.set(key, uri);
  for (const old of kept.keys()) {
    if (kept.size <= KEPT) break;
    kept.delete(old);
  }
};

export function SentPhoto({ mateId, name }: { mateId: string; name: string }) {
  const theme = useTheme();
  const mac = useMac();
  const here = useMacPart((now) => now.here);
  const key = `${mateId}/${name}`;
  const [uri, setUri] = useState(() => kept.get(key) ?? null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (uri || !here) return;
    let gone = false;
    mac.photoOf(mateId, name).then(
      (data) => {
        const next = `data:image/jpeg;base64,${data}`;
        keep(key, next);
        if (!gone) setUri(next);
      },
      () => {
        if (!gone) setFailed(true);
      },
    );
    return () => {
      gone = true;
    };
  }, [uri, here, tries, mac, mateId, name, key]);

  if (uri) return <Image accessible accessibilityRole="image" accessibilityLabel="Photo" source={{ uri }} style={[styles.photo, { backgroundColor: theme.muted }]} />;
  const missing = failed || !here;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={missing ? "Photo not available. Try again" : "Loading photo"}
      disabled={!failed || !here}
      onPress={() => {
        setFailed(false);
        setTries((count) => count + 1);
      }}
      style={[styles.photo, styles.empty, { backgroundColor: theme.muted }]}>
      {missing ? <Text style={[styles.words, { color: theme.inkFaint }]}>Photo not available</Text> : <ActivityIndicator color={theme.inkFaint} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  photo: { width: 132, height: 132, borderRadius: 12 },
  empty: { alignItems: "center", justifyContent: "center", padding: space.sm },
  words: { fontFamily: font.regular, fontSize: 13, textAlign: "center" },
});
