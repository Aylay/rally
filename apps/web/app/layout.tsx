import type { Metadata } from "next";
import localFont from "next/font/local";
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

const SITE_URL = "https://rally.lucas-attali.me";
const TITLE = text("meta.title"), DESCRIPTION = text("meta.description");
const IMAGE_ALT = text("meta.imageAlt");

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, url: SITE_URL, siteName: text("meta.siteName"), type: "website", locale: "en_AU" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en-AU" className={`${display.variable} ${body.variable}`}>
      <body suppressHydrationWarning>
        {/* The image itself comes from opengraph-image.png, for both. Next.js only reads its alternative text from
            a file of its own, which would repeat texts.json: these two tags add it, and React moves them to the head. */}
        <meta property="og:image:alt" content={IMAGE_ALT} />
        <meta name="twitter:image:alt" content={IMAGE_ALT} />
        {children}
      </body>
    </html>
  );
  }
