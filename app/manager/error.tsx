"use client";

import { ErrorPanel } from "@/components/site/ErrorPanel";

export default function ManagerError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorPanel error={error} retry={retry} homeHref="/manager/branch" homeLabel="Back to branch settings" />;
}
