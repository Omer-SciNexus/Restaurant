// Sends an error caught by an error boundary to /api/v1/client-errors. Errors from Server
// Components arrive with a `digest` and were already reported on the server, so they are skipped.
// Never throws: a failed report must not break the error page.

export function errorDigest(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "digest" in error && error.digest) return String(error.digest);
  return undefined;
}

export function reportClientError(error: unknown): void {
  if (typeof window === "undefined" || errorDigest(error)) return;
  try {
    const value = error instanceof Error ? error : new Error(typeof error === "string" ? error : "A non-error value was thrown");
    const body = JSON.stringify({
      name: (value.name || "Error").slice(0, 200),
      message: value.message.slice(0, 1000),
      stack: value.stack?.slice(0, 8000),
      path: window.location.pathname.slice(0, 500),
    });
    void fetch("/api/v1/client-errors", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {
    // Reporting is best effort.
  }
}
