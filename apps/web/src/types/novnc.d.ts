// @novnc/novnc ships no types. Only what mate-screen.tsx calls is declared.
declare module "@novnc/novnc" {
  export interface RFBOptions {
    credentials?: { password?: string; username?: string; target?: string };
    shared?: boolean;
    wsProtocols?: string[];
  }
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string, options?: RFBOptions);
    scaleViewport: boolean;
    clipViewport: boolean;
    resizeSession: boolean;
    viewOnly: boolean;
    background: string;
    focus(): void;
    blur(): void;
    disconnect(): void;
    sendKey(keysym: number, code: string | null, down?: boolean): void;
  }
}

declare module "@novnc/novnc/core/input/keysym.js" {
  const KeyTable: Record<string, number>;
  export default KeyTable;
}

declare module "@novnc/novnc/core/input/keysymdef.js" {
  const keysyms: { lookup(codepoint: number): number };
  export default keysyms;
}

declare module "@novnc/novnc/core/util/logging.js" {
  export function initLogging(level: "debug" | "info" | "warn" | "error" | "none"): void;
}
