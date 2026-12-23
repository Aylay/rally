import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Served by the site. The fallback fonts are those of --display and --text, in globals.css.
const display = localFont({
  src: "./fonts/sofia-sans-extra-condensed-latin-wght-normal.woff2",
  weight: "1 1000",
  variable: "--font-display",
  adjustFontFallback: false,
});
const text = localFont({
  src: "./fonts/sofia-sans-latin-wght-normal.woff2",
  weight: "1 1000",
  variable: "--font-text",
  adjustFontFallback: false,
});

export const metadata: Metadata = {
  metadataBase: new URL("https://rally.lucas-attali.me"),
  title: "Rally — a shared real-time match companion",
  description:
    "Everyone sees the same second of the match. Make predictions, climb a live multiplayer leaderboard. Built with React, TypeScript and AWS.",
  openGraph: {
    title: "Rally — a shared real-time match companion",
    description:
      "Everyone sees the same second of the match. Make predictions, climb a live multiplayer leaderboard. Built with React, TypeScript and AWS.",
    url: "https://rally.lucas-attali.me",
    siteName: "Rally",
    type: "website",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "Rally — a shared real-time match companion",
    description:
      "Everyone sees the same second of the match. Make predictions, climb a live multiplayer leaderboard.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en-AU" className={`${display.variable} ${text.variable}`}>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
  }
