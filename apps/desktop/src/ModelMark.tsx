import { CloudMark } from "./edition-mark";
import { cn } from "./lib";
import type { Model } from "./types";

// The makers' marks, the web's (apps/web/public/providers), kept in the page: a file beside it may not be used as a mask.
const files = import.meta.glob<string>("./makers/*.svg", { query: "?inline", import: "default", eager: true });
/** Marks of one shape take the colour of the text around them (apps/web/src/lib/mate-chat/providers.ts). */
const ONE_SHAPE = new Set(["anthropic", "openai", "qwen", "x-ai", "amazon", "xiaomi", "liquid", "thinkingmachines", "z-ai"]);

/** Who made a model, by its mark. One without a mark here shows its first letter. */
export function ModelMark({ model, size = 14 }: { model?: Model; size?: number }) {
  if (!model) return null;
  if (model.provider === "casuro") return <CloudMark size={size} />;
  const file = files[`./makers/${model.provider}.svg`], box = { width: size, height: size };
  if (!file) return <span aria-hidden className="flex shrink-0 items-center justify-center rounded-sm bg-tint/14 text-[9px] leading-none font-medium" style={box}>{model.name.slice(0, 1)}</span>;
  if (!ONE_SHAPE.has(model.provider)) return <img src={file} alt="" draggable={false} className={cn("shrink-0 object-contain", model.provider === "moonshotai" && "rounded-[22%] dark:ring-1 dark:ring-white/40")} style={box} />;
  const mask = `url("${file}") center / contain no-repeat`;
  return <span aria-hidden className="shrink-0 bg-current" style={{ ...box, mask, WebkitMask: mask }} />;
}

/** A model that is not in the list, by its own id: "z-ai/glm-5.3-flash" is GLM 5.3 Flash. Short words without a vowel are initials. */
export function modelOf(id: string): Model {
  const words = id.split("/").pop()!.split(/[-_:\s]+/).filter(Boolean);
  return { id, provider: id.includes("/") ? id.split("/")[0] : "", name: words.map((w) => (/^[^aeiouy\d\W]{2,3}$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(" ") };
}
