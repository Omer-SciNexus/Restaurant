"use client";

import { ErrorPanel } from "@/components/site/ErrorPanel";

export default function AuthError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorPanel error={error} retry={retry} homeHref="/" homeLabel="Go to the home page" />;
}
