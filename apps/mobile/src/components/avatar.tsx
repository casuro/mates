import { useState, type ReactNode } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { font, useTheme } from "@/lib/theme";

// A person's or an organisation's picture: the image when there is one and
// it loads, else what stands in for it (an icon, or the name's initial on
// the muted fill).
export function Avatar({
  uri,
  name,
  size,
  square = false,
  fallback,
}: {
  uri?: string | null;
  /** Whose it is: read out, and its initial is the stand-in. */
  name: string;
  size: number;
  /** An organisation's mark is a rounded square; a person's is a circle. */
  square?: boolean;
  /** Shown in place of the initial when there is no picture. */
  fallback?: ReactNode;
}) {
  const theme = useTheme();
  const [failed, setFailed] = useState<string | null>(null);
  const shape = { width: size, height: size, borderRadius: square ? size * 0.28 : size / 2 };
  if (uri && failed !== uri) {
    return (
      <Image
        accessibilityLabel={name}
        source={{ uri }}
        onError={() => setFailed(uri)}
        style={[shape, { backgroundColor: theme.muted }]}
      />
    );
  }
  return (
    <View accessibilityLabel={name} style={[styles.stand, shape, { backgroundColor: theme.muted }]}>
      {fallback ?? (
        <Text style={[styles.initial, { color: theme.inkSoft, fontSize: size * 0.4 }]}>
          {name.trim().charAt(0).toUpperCase()}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stand: { alignItems: "center", justifyContent: "center" },
  initial: { fontFamily: font.medium },
});
