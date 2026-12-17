import { Router } from "express";
import type { HealthController } from "../controllers/healthController";

export function createHealthRoutes(controller: HealthController): Router {
  const router = Router();
  router.get("/", controller.readLiveness);
  return router;
}
