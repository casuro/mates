import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // Same as the web app: existing debt, burn down over time.
      "@typescript-eslint/no-explicit-any": "warn",
      // As in the web app's config (eslint-config-next sets it to warn).
      "@typescript-eslint/no-unused-vars": "warn",
    },
  },
  {
    ignores: ["node_modules/**", "dist/**", "convex/_generated/**", "template/**"],
  },
);
