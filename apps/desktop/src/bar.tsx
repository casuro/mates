// The page of Wingmate's bar, a window of its own at the top of the screen (electron/mac-bar.cjs). BarView.tsx draws it.
import "@fontsource-variable/funnel-sans";
import "./styles.css";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BarView } from "./BarView";
import { IconMotion } from "./icons";
import type { BarApi, BarState } from "./types";

const onLevel: BarApi["onLevel"] = (cb) => window.bar.onLevel(cb), onSize = (width: number, height: number) => void window.bar.size(width, height);

function Bar() {
  const [state, setState] = useState<BarState | null>(null);
  useEffect(() => {
    let heard = false;
    window.bar.onState((s) => { heard = true; setState(s); });
    void window.bar.state().then((s) => { if (!heard) setState(s); });
  }, []);
  return <BarView state={state} onLevel={onLevel} onSize={onSize} onStop={() => void window.bar.stop()} onAllow={(what) => void window.bar.allow(what)} onMove={(to) => window.bar.move(to)} onAnswer={(yes) => void window.bar.answer(yes)} />;
}

createRoot(document.getElementById("root")!).render(<IconMotion><Bar /></IconMotion>);
