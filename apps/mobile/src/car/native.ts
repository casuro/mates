import { requireOptionalNativeModule, type NativeModule } from "expo";
import type { CarVoice } from "./screen";

// The car's screen (modules/car). Null where there is none: an older build, or a test.

type Events = {
  change(event: { visible: boolean }): void;
  press(event: { id: string }): void;
  pick(event: { id: string }): void;
  /** The list of mates covers the voice screen. */
  list(): void;
  open(event: { url: string }): void;
  interrupted(): void;
  tick(): void;
};
declare class Car extends NativeModule<Events> {
  /** Whether this build was made for CarPlay (plugins/with-carplay.js). */
  enabled: boolean;
  hello(): void;
  show(voice: CarVoice): void;
  rows(rows: { id: string; title: string; image?: string }[]): void;
  mayListen(): boolean;
}

export const car = requireOptionalNativeModule<Car>("MatesCar");
