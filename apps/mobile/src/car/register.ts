import { AppRegistry } from "react-native";
import { CarApp } from "./app";
import { car } from "./native";
import { tickedTimers, type Clock } from "./timers";

// Asked first of all by index.js, in a build for CarPlay: the timers have to be
// replaced before anybody sets one, and the car may be the first to open the app.

if (car?.enabled) {
  const tick = tickedTimers(globalThis as unknown as Clock);
  car.addListener("tick", tick);
  AppRegistry.registerComponent("MatesCar", () => CarApp);
}
