import type { Metadata } from "next";
import "./globals.css";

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
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col" suppressHydrationWarning>{children}</body>
    </html>
  );
  }
