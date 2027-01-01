import type { Metadata } from "next";
import localFont from "next/font/local";
import { SITE_URL, metadataOf } from "./siteMetadata";
import { text } from "./texts";
import "./globals.css";

// Served by the site. The fallback fonts are those of --display and --text, in globals.css.
const display = localFont({
  src: "./fonts/sofia-sans-extra-condensed-latin-wght-normal.woff2",
  weight: "1 1000",
  variable: "--font-display",
  adjustFontFallback: false,
});
const body = localFont({
  src: "./fonts/sofia-sans-latin-wght-normal.woff2",
  weight: "1 1000",
  variable: "--font-text",
  adjustFontFallback: false,
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  ...metadataOf({ title: text("meta.home.title"), description: text("meta.home.description"), url: SITE_URL }),
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en-AU" className={`${display.variable} ${body.variable}`}>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
  }
