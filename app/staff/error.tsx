"use client";

import { ErrorPanel } from "@/components/site/ErrorPanel";

export default function StaffError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorPanel error={error} retry={retry} homeHref="/staff/orders" homeLabel="Back to orders" />;
}
