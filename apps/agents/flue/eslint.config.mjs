import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Flue's use* functions (useTool, useSandbox, ...) follow the rules of
    // hooks; the places that break them on purpose say so line by line.
    plugins: { "react-hooks": reactHooks },
    rules: { "react-hooks/rules-of-hooks": "error" },
  },
  {
    rules: {
      // Same as the web app: existing debt, burn down over time.
      "@typescript-eslint/no-explicit-any": "warn",
      // As in the web app's config (eslint-config-next sets it to warn).
      "@typescript-eslint/no-unused-vars": "warn",
    },
  },
  {
    // The starter is linted by its own config (template-app/eslint.config.mjs).
    ignores: ["node_modules/**", "dist/**", "convex/_generated/**", "template-app/**"],
  },
);
