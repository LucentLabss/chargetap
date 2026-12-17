import { Router } from "express";
import type { ChargingSessionController } from "../controllers/chargingSessionController";

export function createChargingSessionRoutes(controller: ChargingSessionController): Router {
  const router = Router();
  router.post("/", controller.startSession);
  router.get("/:sessionId", controller.readSession);
  router.post("/:sessionId/extend", controller.extendSession);
  router.post("/:sessionId/stop", controller.stopSession);
  return router;
}
