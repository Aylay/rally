import type { Metadata } from "next";
import localFont from "next/font/local";
import shareImage from "./share-image.png";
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
// Not named opengraph-image.png: Next.js would then use the file without its alternative text.
const IMAGES = [{
  url: shareImage.src, type: "image/png", width: shareImage.width, height: shareImage.height, alt: text("meta.imageAlt"),
}];

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    title: TITLE, description: DESCRIPTION, url: SITE_URL, siteName: text("meta.siteName"), type: "website", locale: "en_AU", images: IMAGES,
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: IMAGES },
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
