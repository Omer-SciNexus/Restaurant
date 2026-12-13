"use client";

import { ErrorPanel } from "@/components/site/ErrorPanel";
import "./globals.css";

// Replaces the root layout when the root layout itself fails, so it brings its own <html>,
// <body>, title and styles. Rare: the root layout only sets fonts and metadata.
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body className="min-h-dvh">
        <title>Something went wrong · Nature Food</title>
        <main id="main">
          <ErrorPanel error={error} retry={retry} homeHref="/" homeLabel="Go to the home page" />
        </main>
      </body>
    </html>
  );
}
