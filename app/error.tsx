"use client";

import Link from "next/link";
import { ErrorPanel } from "@/components/site/ErrorPanel";
import { Logo } from "@/components/ui/Logo";

// Catches errors in the area layouts themselves (account, staff, admin...) and in pages with no
// error.tsx of their own, such as cooking mode. Those layouts are gone, so this brings its own frame.
export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <>
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex min-h-16 max-w-7xl items-center px-4">
          <Link href="/" aria-label="Nature Food home">
            <Logo />
          </Link>
        </div>
      </header>
      <main id="main">
        <ErrorPanel error={error} retry={retry} homeHref="/" homeLabel="Go to the home page" />
      </main>
    </>
  );
}
