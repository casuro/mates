import type { FlueConversationMessage } from "@flue/react";

// Watching a mate's computer: when there is something to watch, the address
// it is watched at, and what the picture does as its connection comes and
// goes. Pure (tests/mate-computer-watch.test.mjs); drawn by
// components/chat/mate-computer.tsx. The address carries a password: it is
// never logged and never put in an error.

/** What a mate has in hand on its computer. */
export type ComputerApp = "Browser" | "Terminal" | "Files";

const APP_OF: Record<string, ComputerApp> = {
  bash: "Terminal",
  read: "Files",
  write: "Files",
  edit: "Files",
  grep: "Files",
  glob: "Files",
};

function appOf(tool: string): ComputerApp | undefined {
  return tool.startsWith("browser_") ? "Browser" : Object.hasOwn(APP_OF, tool) ? APP_OF[tool] : undefined;
}

export type ComputerUse = { on: boolean; app?: ComputerApp };

/**
 * Whether the newest turn is on the computer, read off its steps, and with
 * what. The computer stays up between turns, so its being up says nothing;
 * but each turn starts with it put away (apps/agents/flue/src/agents/mate.ts)
 * and takes it out by opening the browser or turning it on. Null while the
 * turn has not said either way.
 */
export function computerUse(messages: readonly FlueConversationMessage[]): ComputerUse | null {
  const turn = messages[messages.length - 1]?.submissionId;
  let use = null as ComputerUse | null;
  for (const message of messages) {
    if (turn === undefined || message.submissionId !== turn) continue;
    for (const part of message.parts) {
      if (part.type !== "dynamic-tool") continue;
      const app = appOf(part.toolName);
      if (app) use = { on: true, app };
      else if (part.toolName === "computer_on") use = { on: true, app: use?.app };
      else if (part.toolName === "computer_off" && part.state === "output-available") use = { on: false };
    }
  }
  return use;
}

/**
 * The address to watch, or null. The web's rule (apps/web/src/components/
 * mates/mate-screen.tsx): the computer is running, and the mate's view was
 * made on that very computer. The computer reports "starting" again partway
 * through a turn, as its shell attaches; a view already being watched is
 * kept through that.
 */
export function watchable(
  workspace: { status: "off" | "starting" | "running"; sandboxId?: string } | null | undefined,
  streamUrl: string | undefined,
  watched: string | null,
): string | null {
  if (!workspace?.sandboxId || !streamUrl?.includes(workspace.sandboxId)) return null;
  if (workspace.status === "running") return streamUrl;
  return workspace.status === "starting" && watched === streamUrl ? streamUrl : null;
}

/**
 * E2B's noVNC page for a view, to look at only: noVNC then sends no key, no
 * click and no clipboard. Written afresh with the host and the password, so
 * nothing else in the address can point the page elsewhere. Its settings are
 * read with decodeURIComponent, hence not URLSearchParams, which writes a
 * space as "+". Null for an address that is not one.
 */
export function viewOnlyAddress(streamUrl: string, small = false): { uri: string; host: string } | null {
  try {
    const url = new URL(streamUrl);
    const password = url.searchParams.get("password");
    if (url.protocol !== "https:" || !password) return null;
    const settings = {
      autoconnect: "true",
      reconnect: "false",
      resize: "scale",
      view_only: "true",
      // The small picture is 84 points wide: a rougher one is less to send.
      ...(small ? { quality: "2" } : {}),
      password,
    };
    const query = Object.entries(settings).map(([name, value]) => `${name}=${encodeURIComponent(value)}`);
    return { uri: `https://${url.host}/vnc.html?${query.join("&")}`, host: url.host };
  } catch {
    return null;
  }
}

/** Whether the page may go to an address: its own, and no other. */
export function mayLoad(url: string, host: string): boolean {
  try {
    const to = new URL(url);
    return to.protocol === "https:" && to.host === host && to.pathname === "/vnc.html";
  } catch {
    return false;
  }
}

/** How long to wait before each reconnect after a drop, as on the web. */
export const RETRY_DELAYS_MS = [1_000, 3_000, 6_000, 10_000];
/** A page that has not connected by now is not going to. */
export const CONNECT_TIMEOUT_MS = 15_000;

export type Stream = {
  /**
   * waiting: dropped, about to try again. dropped: gave up. away: the app is
   * in the background. ended: over, its last picture kept. gone: over, with
   * no picture to keep.
   */
  phase: "connecting" | "live" | "waiting" | "dropped" | "away" | "ended" | "gone";
  drops: number;
  /** Which page load this is; a new one starts from nothing. */
  page: number;
};

export type StreamEvent = "live" | "drop" | "retry" | "again" | "away" | "back" | "end";

export function streamAfter(stream: Stream, event: StreamEvent): Stream {
  const { phase, drops, page } = stream;
  const fresh: Stream = { phase: "connecting", drops: 0, page: page + 1 };
  const over = phase === "ended" || phase === "gone";
  switch (event) {
    case "live":
      return phase === "connecting" ? { ...stream, phase: "live", drops: 0 } : stream;
    case "drop":
      // The kept picture went with its page.
      if (phase === "ended") return { ...stream, phase: "gone" };
      if (phase !== "connecting" && phase !== "live") return stream;
      return { ...stream, phase: drops < RETRY_DELAYS_MS.length ? "waiting" : "dropped" };
    case "retry":
      return phase === "waiting" ? { ...fresh, drops: drops + 1 } : stream;
    case "again":
      return phase === "away" ? stream : fresh;
    case "away":
      return over ? stream : { ...stream, phase: "away" };
    case "back":
      return phase === "away" ? fresh : stream;
    case "end":
      return over ? stream : { ...stream, phase: phase === "live" ? "ended" : "gone" };
  }
}

/** Whether the page is there at all: nothing is connected otherwise. */
export function streamMounted({ phase }: Stream): boolean {
  return phase === "connecting" || phase === "live" || phase === "ended";
}

// Runs in noVNC's page (E2B's build of noVNC 1.7) before its own scripts.
// Only the picture is left showing, whatever the page puts up around it. The
// page says one word to the app, "live" or "dropped", read off the classes
// noVNC keeps on <html>. casuroRest() keeps the last picture and closes the
// connection: noVNC takes its canvas away when it disconnects, so a copy
// takes its place.
export const PAGE_SCRIPT = `(() => {
  const root = document.documentElement;
  const style = document.createElement("style");
  style.textContent =
    "html, html body, html #noVNC_container, html #noVNC_container > div { background: transparent !important; }" +
    "html body > *:not(#noVNC_container):not(#casuro_last), html #noVNC_keyboardinput { display: none !important; }" +
    "html #noVNC_container { border-radius: 0 !important; }" +
    "#casuro_last { position: fixed; inset: 0; width: 100%; height: 100%; object-fit: contain; }";
  const dress = () => { if (!style.isConnected) root.appendChild(style); };
  dress();
  document.addEventListener("DOMContentLoaded", dress);

  const sockets = [];
  const Socket = window.WebSocket;
  // Kept as they are made, each the browser's own: noVNC refuses a subclass.
  window.WebSocket = new Proxy(Socket, {
    construct(target, args) { const socket = new target(...args); sockets.push(socket); return socket; },
  });

  let said = "";
  let begun = false;
  let resting = false;
  const say = (word) => {
    if (resting || said === word) return;
    said = word;
    window.ReactNativeWebView.postMessage(word);
  };
  new MutationObserver((changes) => {
    // A connection refused at once has come and gone before this runs.
    if (changes.some(({ oldValue }) => oldValue && oldValue.includes("noVNC_connecting"))) begun = true;
    const is = (state) => root.classList.contains("noVNC_" + state);
    if (is("connected")) { begun = true; say("live"); }
    else if (is("connecting")) begun = true;
    else if (begun && !is("disconnecting")) say("dropped");
  }).observe(root, { attributes: true, attributeOldValue: true, attributeFilter: ["class"] });

  window.casuroRest = () => {
    if (resting) return;
    resting = true;
    const screen = document.querySelector("#noVNC_container canvas");
    if (screen && screen.width && screen.height) {
      const last = document.createElement("canvas");
      last.id = "casuro_last";
      last.width = screen.width;
      last.height = screen.height;
      last.getContext("2d").drawImage(screen, 0, 0);
      document.body.appendChild(last);
    }
    for (const socket of sockets) socket.close();
  };
})();
true;`;

export const REST_SCRIPT = "window.casuroRest && window.casuroRest(); true;";
