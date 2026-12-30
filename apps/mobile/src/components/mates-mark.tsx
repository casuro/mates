import { Image } from "react-native";

// The Mates mark, the icon of the app made small.
export function MatesMark({ size = 14 }: { size?: number }) {
  return (
    <Image
      source={require("../../assets/images/mates-mark.png")}
      style={{ width: size, height: size, borderRadius: size * 0.22 }}
      accessibilityElementsHidden
    />
  );
}
