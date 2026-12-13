import type { Instrumentation } from "next";
import { reportError } from "@/lib/monitoring";

// Server errors Next.js catches itself: page and layout rendering, Server Actions that throw,
// and route handlers not wrapped in lib/api.ts handle(). API errors caught by handle() are
// reported there instead, so nothing is sent twice.
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  await reportError(error, {
    request: { path: request.path, method: request.method },
    tags: { routeType: context.routeType, routePath: context.routePath },
  });
};
