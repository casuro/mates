import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const eslintConfig = [
  ...coreWebVitals,
  ...typescript,
  {
    rules: {
      // Prevent console statements in production
      "no-console": process.env.NODE_ENV === "production" ? "error" : "warn",
      // TODO: existing debt (~1600 occurrences) predating the eslint-config-next 16
      // upgrade; burn down over time, then restore to "error".
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    ignores: ["node_modules/**", ".next/**", "out/**", "convex/_generated/**", "micro-apps/**"],
  },
];

export default eslintConfig;
