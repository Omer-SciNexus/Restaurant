"use client";

import { ErrorPanel } from "@/components/site/ErrorPanel";

export default function AdminError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorPanel error={error} retry={retry} homeHref="/admin" homeLabel="Back to admin" />;
}
