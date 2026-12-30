"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";

/**
 * Light or dark, chosen by each person and kept in their browser.
 * The class goes on <html>, which is what the `dark`
 * variant and the token block in globals.css read. Until someone picks,
 * it follows their computer's light or dark setting.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}
