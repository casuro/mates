import { createRequire } from "node:module";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** The desktop of the first steps in a plain browser: what electron/wallpaper.cjs gives the app, made the same way. Only while developing, and kept nowhere. */
const devWallpaper: Plugin = {
  name: "dev-wallpaper", apply: "serve",
  configureServer({ middlewares }) {
    const wallpaper: () => Promise<string | null> = createRequire(import.meta.url)("./electron/wallpaper.cjs").createWallpaper();
    middlewares.use("/dev-wallpaper", (_req, res) => void wallpaper().then((picture) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(picture)); }));
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), devWallpaper],
  base: "./",
  // File events go missing in this folder, so the dev server looks for changes itself.
  server: { watch: { usePolling: true, interval: 400, ignored: ["**/dist/**", "**/release/**", "**/electron/**"] } },
  // bar.html is the bar of Wingmate, a window of its own.
  build: { outDir: "dist", emptyOutDir: true, rolldownOptions: { input: ["index.html", "bar.html"] } },
});
