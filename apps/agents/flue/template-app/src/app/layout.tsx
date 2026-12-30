import type { Metadata } from "next";
import { Geist } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

// The app's fonts: a body face and a heading face, read in globals.css as
// font-sans and font-display. Geist is the starter's placeholder for both;
// an app picks its own pair here (AGENTS.md, "Design").
const body = Geist({ subsets: ["latin"], variable: "--font-body" });
const heading = Geist({ subsets: ["latin"], variable: "--font-heading" });

export const metadata: Metadata = {
  title: "My app",
  description: "Built with Mates",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${body.variable} ${heading.variable}`}>
      <body>
        {children}
        <Toaster />
      </body>
    </html>
  );
}
