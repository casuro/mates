// @ts-check
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://getmates.co",
  build: { inlineStylesheets: "always", format: "file" },
  devToolbar: { enabled: false },
});
