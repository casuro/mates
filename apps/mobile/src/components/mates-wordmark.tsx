import { StyleSheet, Text, View } from "react-native";
import { MatesMark } from "@/components/mates-mark";
import { font, useTheme } from "@/lib/theme";

// The mark and the product's name beside it, in the surface's ink.
export function MatesWordmark({ height = 22 }: { height?: number }) {
  return (
    <View style={styles.row} accessible accessibilityRole="image" accessibilityLabel="Mates">
      <MatesMark size={height} />
      <Text allowFontScaling={false} style={{ fontFamily: font.display, fontSize: height * 0.86, color: useTheme().ink }}>
        Mates
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({ row: { flexDirection: "row", alignItems: "center", gap: 7 } });
