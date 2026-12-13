"use client";

import { ErrorPanel } from "@/components/site/ErrorPanel";

export default function AccountError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorPanel error={error} retry={retry} homeHref="/account" homeLabel="Back to your account" />;
}
