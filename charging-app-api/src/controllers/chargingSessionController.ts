import type { RequestHandler } from "express";
import { InvalidChargingRequestError, type ChargingService, type StartSessionRequest } from "../core";

export type ChargingSessionController = {
  startSession: RequestHandler;
  readSession: RequestHandler;
  extendSession: RequestHandler;
  stopSession: RequestHandler;
};

function readAccountId(locals: Record<string, unknown>): string {
  return locals.accountId as string;
}

export function createChargingSessionController(chargingService: ChargingService): ChargingSessionController {
  return {
    async startSession(request, response) {
      if (request.body === null || typeof request.body !== "object") {
        throw new InvalidChargingRequestError("A JSON body is required");
      }
      const view = await chargingService.startSession(readAccountId(response.locals), request.body as StartSessionRequest);
      response.status(201).json(view);
    },

    async readSession(request, response) {
      response.json(await chargingService.readSession(readAccountId(response.locals), request.params.sessionId as string));
    },

    async extendSession(request, response) {
      response.json(await chargingService.extendSession(readAccountId(response.locals), request.params.sessionId as string));
    },

    async stopSession(request, response) {
      response.json(await chargingService.stopSession(readAccountId(response.locals), request.params.sessionId as string));
    },
  };
}
