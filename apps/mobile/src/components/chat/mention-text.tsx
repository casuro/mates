import { StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import { Face } from "@/components/face";
import type { Who } from "@/lib/channels";
import { mentionRanges } from "@/lib/mate-chat";
import { mateInk } from "@/lib/mate-look";
import { font, useTheme } from "@/lib/theme";

// A message's text with the members it mentions as chips, as the web draws
// them (apps/web/src/components/mates/channel-mentions.tsx MentionChip):
// the member's face and name on a small pill, in the line, in the same type
// as the words around it. On a dark bubble the pill is a faint white one;
// on a light one it takes a tint of a mate's own colour, or a faint grey
// for a person.
//
// The line is laid out as a wrapping row of words and chips rather than as
// one Text with views inside it: a view inside a Text sits on the baseline,
// where it can be neither centred on the line nor kept from being clipped.

/** A colour at part strength, from its hex: "#f97316" at 0.14. */
function tint(hex: string, alpha: number): string {
  const value = parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/** A line's height, and so a chip's: the message text's own. */
const LINE = 23;

function Chip({ who, dark, style }: { who: Who; dark: boolean; style?: StyleProp<TextStyle> }) {
  const theme = useTheme();
  const ink = who.kind === "agent" ? mateInk(who.look?.color) : null;
  const fill = dark ? "rgba(255, 255, 255, 0.16)" : ink ? tint(ink, 0.14) : theme.ring;
  return (
    <View accessible accessibilityLabel={`@${who.name}`} style={[styles.chip, { backgroundColor: fill }]}>
      <Face who={who} size={17} />
      <Text style={[style, styles.name, !dark && ink ? { color: ink } : null]}>{who.name}</Text>
    </View>
  );
}

type Piece = { text: string } | { who: Who };

/** One line's pieces: its words, each with the space after it, and its mentions. */
function pieces(line: string, members: readonly Who[]): Piece[] {
  const out: Piece[] = [];
  const words = (text: string) => {
    for (const word of text.match(/\S+\s*|\s+/g) ?? []) out.push({ text: word });
  };
  let cursor = 0;
  for (const range of mentionRanges(line, members)) {
    if (range.start > cursor) words(line.slice(cursor, range.start));
    out.push({ who: range.member });
    cursor = range.end;
  }
  if (cursor < line.length) words(line.slice(cursor));
  return out;
}

export function MentionText({
  text,
  members,
  dark = false,
  style,
}: {
  text: string;
  /** Who the message mentioned; anyone else's "@Name" stays plain text. */
  members: readonly Who[];
  /** On a dark bubble (the reader's own). */
  dark?: boolean;
  /** The message text's own style: the chips' names are set in it too. */
  style?: StyleProp<TextStyle>;
}) {
  return (
    <View accessible accessibilityLabel={text}>
      {text.split("\n").map((line, i) => (
        <View key={i} style={styles.line}>
          {pieces(line, members).map((piece, j) =>
            "who" in piece ? (
              <Chip key={j} who={piece.who} dark={dark} style={style} />
            ) : (
              <Text key={j} style={[style, styles.word]}>
                {piece.text}
              </Text>
            ),
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", minHeight: LINE },
  word: { lineHeight: LINE },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: LINE,
    paddingLeft: 3,
    paddingRight: 7,
    borderRadius: 7,
  },
  // The same size as the words around it, a weight heavier.
  name: { fontFamily: font.medium, lineHeight: LINE },
});
