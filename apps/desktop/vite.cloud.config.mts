import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const web = fileURLToPath(new URL("../web/src", import.meta.url));
/** The web's audit sentences take one list of words from a file of components; the words are the shared chat rules', and the components stay out. */
const wordsOnly = {
  name: "words-only", enforce: "pre" as const,
  resolveId: (id: string, from?: string) => (id === "../mates/mate-sharing" && from?.endsWith("mate-audit/describe.ts") ? "\0sharing-words" : null),
  load: (id: string) => (id === "\0sharing-words" ? `export { SHARING_LEVEL_LABEL as LEVEL_LABEL } from ${JSON.stringify(`${web}/lib/mate-chat/channels.ts`)};` : null),
};

/** scripts/cloud-clients.mjs, into the one file electron/cloud reads. */
export default defineConfig({
  resolve: { alias: { "@": web } },
  plugins: [wordsOnly],
  build: {
    outDir: "electron/cloud", emptyOutDir: false, copyPublicDir: false, target: "node22", minify: false,
    rolldownOptions: { experimental: { attachDebugInfo: "none" } }, // or it names the folder each file came from
    lib: { entry: "scripts/cloud-clients.mjs", formats: ["cjs"], fileName: () => "clients.cjs" },
  },
});
