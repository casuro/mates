import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// One icon at a time; the types for this path come from tsconfig.json.
import { CaretLeftIcon } from "phosphor-react-native/src/icons/CaretLeft";
import { font, space, useTheme } from "@/lib/theme";

/** The bar of a screen that stands beside the app rather than in it (use-server, connect-mac): the way out, and what it is. */
export function ScreenBar({ title, onClose }: { title: string; onClose(): void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingTop: insets.top }]}>
      <View style={styles.row}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={8} onPress={onClose} style={styles.back}>
          <CaretLeftIcon size={22} color={theme.ink} />
        </Pressable>
        <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: theme.ink }]}>
          {title}
        </Text>
        <View style={styles.back} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { paddingHorizontal: space.sm },
  row: { flexDirection: "row", alignItems: "center", height: 44 },
  back: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, fontFamily: font.medium, fontSize: 17, textAlign: "center" },
});
