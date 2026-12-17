import type { ErrorRequestHandler } from "express";
import { ChargingServiceError, FiberRpcError } from "../core";
import { describeFailureForLog, type Logger } from "../logger";

const INTERNAL_ERROR_STATUS = 500;
const BAD_GATEWAY_STATUS = 502;

function isUnreachableNodeFailure(failure: unknown): boolean {
  return failure instanceof FiberRpcError || (failure instanceof TypeError && failure.message === "fetch failed");
}

function readClientErrorStatus(failure: unknown): number | null {
  const status = (failure as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500 ? status : null;
}

export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (failure, _request, response, next) => {
    if (response.headersSent) {
      next(failure);
      return;
    }
    if (failure instanceof ChargingServiceError) {
      response.status(failure.httpStatus).json({ message: failure.message });
      return;
    }
    if (isUnreachableNodeFailure(failure)) {
      logger.warn("Merchant Fiber node request failed", describeFailureForLog(failure));
      response.status(BAD_GATEWAY_STATUS).json({ message: "The merchant Fiber node could not complete the request" });
      return;
    }
    const clientErrorStatus = readClientErrorStatus(failure);
    if (clientErrorStatus !== null) {
      response.status(clientErrorStatus).json({ message: "The request body could not be read" });
      return;
    }
    logger.error("Unhandled request failure", describeFailureForLog(failure));
    response.status(INTERNAL_ERROR_STATUS).json({ message: "Internal server error" });
  };
}
