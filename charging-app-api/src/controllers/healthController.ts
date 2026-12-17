import type { RequestHandler } from "express";

export type HealthController = {
  readLiveness: RequestHandler;
};

export function createHealthController(options: { isShuttingDown: () => boolean }): HealthController {
  return {
    readLiveness(_request, response) {
      if (options.isShuttingDown()) {
        response.status(503).json({ status: "shutting-down" });
        return;
      }
      response.json({ status: "ok" });
    },
  };
}
