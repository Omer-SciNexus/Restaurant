import { ApiError, handle, readJson } from "@/lib/api";
import { reportErrorInBackground } from "@/lib/monitoring";
import { clientErrorSchema, isSameOrigin } from "@/lib/validation/client-errors";

// Receives errors caught by the browser's error boundaries, so the collector's key never has
// to be shipped to the browser. Server-rendering errors are reported on the server already.
export const POST = handle(async (request: Request) => {
  if (!isSameOrigin(request.headers.get("origin"), request.headers.get("host"))) {
    throw new ApiError(403, "FORBIDDEN", "Error reports are only accepted from this site.");
  }
  const input = clientErrorSchema.parse(await readJson(request));
  const error = new Error(input.message);
  error.name = input.name;
  error.stack = input.stack;
  reportErrorInBackground(error, { source: "browser", request: { path: input.path, method: "GET" }, tags: { area: "browser" } });
  return new Response(null, { status: 204 });
});
