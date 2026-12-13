"use client";

import { ErrorPanel } from "@/components/site/ErrorPanel";

export default function SiteError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorPanel error={error} retry={retry} homeHref="/menu" homeLabel="Back to the menu" />;
}
