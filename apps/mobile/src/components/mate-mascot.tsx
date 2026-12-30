import { Image } from "react-native";
import { CHARACTER_PORTRAITS } from "@/lib/mascot-characters";
import { mateCharacter } from "@/lib/mate-look";

/** A mate's face: its animal's portrait, at its laptop while it works, as the web draws one that is not live. */
export function MateMascot({
  id,
  name,
  shape,
  size = 40,
  working = false,
}: {
  /** The mate's id, or its principal in a channel: it picks the animal when `shape` names none. */
  id: string;
  name: string;
  shape?: string | null;
  size?: number;
  working?: boolean;
}) {
  return (
    <Image
      source={CHARACTER_PORTRAITS[mateCharacter(id, shape)][working ? "laptop" : "neutral"]}
      style={{ width: size, height: size }}
      accessibilityRole="image"
      accessibilityLabel={name}
    />
  );
}
