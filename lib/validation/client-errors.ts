import { z } from "zod";

/** An error caught by a page's error boundary in the browser. Sizes are capped to keep reports small. */
export const clientErrorSchema = z.object({
  name: z.string().trim().min(1).max(200).default("Error"),
  message: z.string().max(1000),
  stack: z.string().max(8000).optional(),
  path: z.string().max(500).startsWith("/"),
});
export type ClientErrorInput = z.infer<typeof clientErrorSchema>;

/**
 * Browser reports are only taken from this site's own pages. Browsers always send Origin on a
 * cross-site POST, so a missing Origin is not a cross-site page and is let through. This stops
 * other websites posting here; scripts can still fake it, which rate limiting (step 3) covers.
 */
export function isSameOrigin(origin: string | null, host: string | null): boolean {
  if (!origin) return true;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
