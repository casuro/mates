// The part of noVNC that CloudScreen.tsx uses. The package has no types of its own.
declare module "@novnc/novnc" {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, channel: object);
    scaleViewport: boolean;
    background: string;
    disconnect(): void;
  }
}
