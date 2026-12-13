"use client";

import { ErrorPanel } from "@/components/site/ErrorPanel";

export default function DriverError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorPanel error={error} retry={retry} homeHref="/driver" homeLabel="Back to my deliveries" />;
}
