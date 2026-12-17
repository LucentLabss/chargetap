import { Router } from "express";
import type { ChargingService } from "../core";
import { createChargingSessionController } from "../controllers/chargingSessionController";
import { requireAccount, type AccountResolver } from "../middleware/requireAccount";
import { createChargingSessionRoutes } from "./chargingSessionRoutes";

export function createApiRoutes(options: { chargingService: ChargingService; resolveAccountId: AccountResolver }): Router {
  const router = Router();
  router.use(
    "/charging/sessions",
    requireAccount(options.resolveAccountId),
    createChargingSessionRoutes(createChargingSessionController(options.chargingService)),
  );
  return router;
}
