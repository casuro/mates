import type { ComponentType } from "react";
import type { SceneId } from "../first-run";
import type { SceneProps } from "../stage";
// By name, so a scene that is not there yet leaves its page with its words.
const all = import.meta.glob<ComponentType<SceneProps>>("./*.tsx", { eager: true, import: "default" });
export const SCENES = Object.fromEntries(Object.entries(all).map(([path, scene]) => [path.slice(2, -4).toLowerCase(), scene])) as Partial<Record<SceneId, ComponentType<SceneProps>>>;
