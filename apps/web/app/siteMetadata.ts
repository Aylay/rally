// siteMetadata.ts — the tags of a page, for the browser tab and for the links that are shared.
import type { Metadata } from "next";
import shareImage from "./share-image.png";
import { text } from "./texts";

export const SITE_URL = "https://rally.lucas-attali.me";

// Not named opengraph-image.png: Next.js would then use the file without its alternative text.
const IMAGES = [{
  url: shareImage.src, type: "image/png", width: shareImage.width, height: shareImage.height, alt: text("meta.imageAlt"),
}];

/** Always the whole `openGraph` and `twitter`: those of a page replace those of the layout, they do not complete them. */
export const metadataOf = ({ title, description, url }: { title: string; description: string; url: string }): Metadata => ({
  title,
  description,
  openGraph: { title, description, url, siteName: text("meta.siteName"), type: "website", locale: "en_AU", images: IMAGES },
  twitter: { card: "summary_large_image", title, description, images: IMAGES },
});
