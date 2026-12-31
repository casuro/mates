import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/** Two helpers written in C that ws looks for and does without. They are not here, and scripts/dist-check.cjs refuses a file that asks for a package. */
const HELPERS = ["bufferutil", "utf-8-validate"];
/** Where bun runs the build, it takes ws for a part of itself and would leave it out: so it is named by its file. */
const WS = fileURLToPath(new URL("node_modules/ws/wrapper.mjs", import.meta.url));
const whole = {
  name: "whole", enforce: "pre" as const,
  resolveId: (id: string) => (id === "ws" ? WS : HELPERS.includes(id) ? `\0none:${id}` : null),
  load: (id: string) => (id.startsWith("\0none:") ? `throw new Error("not here");` : null),
};

/** scripts/phone-link-parts.mjs, into the one file electron/phone-link reads. For Node, or ws would be its stand-in for a browser. */
export default defineConfig({
  plugins: [whole],
  ssr: { noExternal: true, target: "node" },
  build: {
    ssr: "scripts/phone-link-parts.mjs", outDir: "electron/phone-link", emptyOutDir: false, copyPublicDir: false, target: "node22", minify: false,
    rolldownOptions: { experimental: { attachDebugInfo: "none" }, output: { format: "cjs", entryFileNames: "parts.cjs", codeSplitting: false } },
  },
});
