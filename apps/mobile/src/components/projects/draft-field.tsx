import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, TextInput, type StyleProp, type TextStyle } from "react-native";
import { textToSave } from "@/lib/projects";
import { refusalOf } from "@/lib/refusal";
import { useTheme } from "@/lib/theme";

/** Text typed and not yet on the server, by card and field: it outlives a closed card when a save fails. */
const unsaved = new Map<string, string>();

/**
 * A text of a card, edited in place, as on the web (card-sheet.tsx): what is
 * typed stays whatever arrives meanwhile, is saved on leaving the field or
 * the card, and is let go only once the server has it.
 */
export function DraftField({
  label,
  draftKey,
  saved,
  save,
  max,
  singleLine = false,
  style,
}: {
  label: string;
  draftKey: string;
  saved: string;
  save(text: string): Promise<unknown>;
  max: number;
  /** One paragraph that may not be empty: Return is done. */
  singleLine?: boolean;
  style?: StyleProp<TextStyle>;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState(() => unsaved.get(draftKey));
  const latest = useRef({ saved, save });
  useEffect(() => {
    latest.current = { saved, save };
  }, [saved, save]);
  const sending = useRef<string | null>(null);

  const flush = useCallback(async () => {
    const typed = unsaved.get(draftKey);
    const letGo = () => {
      // Typed on since: that is still to be saved.
      if (unsaved.get(draftKey) !== typed) return;
      unsaved.delete(draftKey);
      setDraft(undefined);
    };
    const text = textToSave(typed, latest.current.saved, singleLine);
    if (text === null) return letGo();
    if (sending.current === text) return;
    sending.current = text;
    try {
      await latest.current.save(text);
      letGo();
    } catch (e) {
      Alert.alert("Not saved", refusalOf(e, "Check your connection and try again."));
    } finally {
      if (sending.current === text) sending.current = null;
    }
  }, [draftKey, singleLine]);

  useEffect(() => () => void flush(), [flush]);

  return (
    <TextInput
      accessibilityLabel={label}
      multiline
      scrollEnabled={false}
      submitBehavior={singleLine ? "blurAndSubmit" : "newline"}
      returnKeyType={singleLine ? "done" : "default"}
      value={draft ?? saved}
      maxLength={max}
      placeholder={label}
      placeholderTextColor={theme.inkFaint}
      onChangeText={(typed) => {
        const text = singleLine ? typed.replace(/\s*\n\s*/g, " ") : typed;
        unsaved.set(draftKey, text);
        setDraft(text);
      }}
      onBlur={() => void flush()}
      style={style}
    />
  );
}
