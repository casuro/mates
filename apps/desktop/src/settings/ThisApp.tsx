import { useEffect, useState } from "react";
import { Segments, Switch } from "../kit";
import { attempt } from "../lib";
import type { TextSize } from "../types";
import { Row } from "./kit";

/** macOS keeps this one, and the person may change it there: it is read again whenever they come back to the app. */
export function StartAtLogin() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    const read = () => void window.api.loginStart.get().then(setOn, () => {});
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);
  if (on === null) return null;
  const save = async (next: boolean) => { setOn(next); if (!await attempt(window.api.loginStart.set(next))) setOn(!next); };
  return <Row label="Start at login"><Switch label="Start at login" on={on} onChange={(next) => void save(next)} /></Row>;
}

const SIZES: { id: TextSize; label: string }[] = [{ id: "small", label: "Small" }, { id: "default", label: "Default" }, { id: "large", label: "Large" }, { id: "larger", label: "Larger" }];

/** Zoom In and Out in the View menu change it too. */
export function TextSizeRow() {
  const [size, setSize] = useState<TextSize>("default");
  useEffect(() => { void window.api.textSize.get().then(setSize, () => {}); return window.api.textSize.onSize(setSize); }, []);
  return <Row label="Text size"><Segments label="Text size" value={size} options={SIZES} onChange={(next) => void attempt(window.api.textSize.set(next))} /></Row>;
}
