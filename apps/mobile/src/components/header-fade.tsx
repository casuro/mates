import { StyleSheet, View } from "react-native";
import { useHeaderHeight } from "expo-router/react-navigation";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useTheme } from "@/lib/theme";

// What a conversation scrolls away under, behind the clock and the header's
// buttons. iOS's own blur there wants a list that is on the screen as it
// opens, and a conversation's list comes only once it is read. Placed last
// in the screen, over the list.
export function HeaderFade() {
  const theme = useTheme();
  const height = useHeaderHeight();
  return (
    <View pointerEvents="none" style={[styles.fade, { height }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="header-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={theme.background} />
            <Stop offset="0.5" stopColor={theme.background} stopOpacity={0.94} />
            <Stop offset="1" stopColor={theme.background} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#header-fade)" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({ fade: { position: "absolute", top: 0, left: 0, right: 0 } });
