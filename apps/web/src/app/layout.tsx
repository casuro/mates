import type { Metadata } from "next";
import { Funnel_Sans, Geist_Mono, Schibsted_Grotesk } from "next/font/google";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { ConvexClientProvider } from "@/components/convex-client-provider";
import { Toaster } from "@/components/ui/sonner";
import { SidebarRoot } from "@/components/sidebar-root";
import { ThemeProvider } from "@/components/theme-provider";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/site";

import "./globals.css";

// The body face. Its variable is what `font-sans` resolves to
// (globals.css --font-sans), so text inside a mono block can go back to it.
const funnelSans = Funnel_Sans({
  subsets: ["latin"],
  variable: "--font-funnel",
});

// What the display face (globals.css --font-display) falls back to when
// the trial files are absent, as on the marketing site.
const schibstedGrotesk = Schibsted_Grotesk({
  subsets: ["latin"],
  variable: "--font-schibsted",
});

// The mono face (globals.css --font-mono): numbers, labels and code. The
// same one the marketing site sets its labels in.
const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: SITE_NAME,
  description: SITE_DESCRIPTION,
  keywords:
    "AI coworkers, mates",
  openGraph: {
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    siteName: SITE_NAME,
    images: [
      // fallback static OG image (1200x630)
      {
        url: "/SocialLogoSEO.png",
        width: 1200,
        height: 630,
        alt: `${SITE_NAME} preview`,
      },
    ],
    locale: "en_US",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    images: ["/SocialLogoSEO.png"],
  },
  icons: {
    icon: [
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon.ico", sizes: "48x48", type: "image/png" },
      {
        url: "/android-chrome-192x192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        url: "/android-chrome-512x512.png",
        sizes: "512x512",
        type: "image/png",
      },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // next-themes sets the theme's class on <html> before React loads, so
  // that element's own attributes are exempt from the hydration check.
  return (
    <html lang="en" suppressHydrationWarning>
      {/* Browser extensions stamp attributes on <body> before React loads
          (ColorZilla's cz-shortcut-listen); only this element's own
          attributes are exempt from the hydration check. */}
      {/* antialiased: macOS otherwise thickens every glyph with subpixel
          smoothing, which made all text read a weight heavier than set. */}
      <body className={`${funnelSans.className} ${funnelSans.variable} ${schibstedGrotesk.variable} ${geistMono.variable} antialiased`} suppressHydrationWarning>
        <ThemeProvider>
          <NuqsAdapter>
            <ConvexClientProvider>
              <Toaster />
              <SidebarRoot>{children}</SidebarRoot>
            </ConvexClientProvider>
          </NuqsAdapter>
        </ThemeProvider>
      </body>
    </html>
  );
}
