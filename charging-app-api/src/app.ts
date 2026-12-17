import express, { type Express } from "express";
import type { ChargingService } from "./core";
import { createHealthController } from "./controllers/healthController";
import { createErrorHandler } from "./middleware/handleErrors";
import { handleNotFound } from "./middleware/handleNotFound";
import type { AccountResolver } from "./middleware/requireAccount";
import { createApiRoutes } from "./routes/apiRoutes";
import { createHealthRoutes } from "./routes/healthRoutes";
import type { Logger } from "./logger";

const REQUEST_BODY_LIMIT = "10kb";

export type AppDependencies = {
  chargingService: ChargingService;
  resolveAccountId: AccountResolver;
  logger: Logger;
  isShuttingDown?: () => boolean;
};

export function createApp(dependencies: AppDependencies): Express {
  const { chargingService, resolveAccountId, logger, isShuttingDown = () => false } = dependencies;
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: REQUEST_BODY_LIMIT }));
  app.use("/health", createHealthRoutes(createHealthController({ isShuttingDown })));
  app.use("/api", createApiRoutes({ chargingService, resolveAccountId }));
  app.use(handleNotFound);
  app.use(createErrorHandler(logger));
  return app;
}
