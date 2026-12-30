import "./dev-refresh";
import "@fontsource-variable/funnel-sans";
import "./styles.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { IconMotion } from "./icons";
import { ErrorScreen, Report, watchPage } from "./trouble";
import { remember, setTheme, type Theme } from "./lib";

async function start() {
  setTheme((remember.get("theme") as Theme | null) ?? "system");
  const root = createRoot(document.getElementById("root")!);
  // For working on the screens in a plain browser: a stand-in for the main process (dev-api.ts).
  if (import.meta.env.DEV && !window.api) {
    if (location.search.includes("faces")) { const { FaceSheet } = await import("./dev-faces"); root.render(<FaceSheet />); return; }
    (await import("./dev-api")).install();
  }
  watchPage();
  root.render(<IconMotion><ErrorScreen><App /></ErrorScreen><Report /></IconMotion>);
}
void start();
