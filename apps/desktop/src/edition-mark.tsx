import mark from "./mates-mark.png?inline";

/** The mark of the hosted service, and of its model that picks a model for each message. Each edition has its own (EDITIONS.md). */
export function CloudMark({ size = 16 }: { size?: number }) {
  return <img src={mark} alt="" draggable={false} className="shrink-0 rounded-[22%]" style={{ width: size, height: size }} />;
}

/** Where the hosted service has the apps mates make, as the first start shows one (first/scenes/Apps.tsx). */
export const APPS_AT = "apps.example";
