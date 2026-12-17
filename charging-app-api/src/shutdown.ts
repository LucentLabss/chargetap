import type { Server } from "node:http";
import { describeFailureForLog, type Logger } from "./logger";

export type GracefulShutdownOptions = {
  server: Server;
  cleanup: () => void | Promise<void>;
  timeoutMs: number;
  logger: Logger;
  exit?: (exitCode: number) => void;
};

const IDLE_CONNECTION_SWEEP_INTERVAL_MS = 50;

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    const idleConnectionSweep = setInterval(() => server.closeIdleConnections(), IDLE_CONNECTION_SWEEP_INTERVAL_MS);
    server.close((failure) => {
      clearInterval(idleConnectionSweep);
      if (failure) reject(failure);
      else resolve();
    });
    server.closeIdleConnections();
  });
}

export function createGracefulShutdown(options: GracefulShutdownOptions) {
  const { server, cleanup, timeoutMs, logger, exit = process.exit } = options;
  let shutdownStarted = false;
  let forcedExit = false;

  return async function shutdown(reason: string, exitCode = 0): Promise<void> {
    if (shutdownStarted) {
      logger.warn("Shutdown already in progress", { reason });
      return;
    }
    shutdownStarted = true;
    logger.info("Shutting down", { reason, timeoutMs });

    const forceExitTimer = setTimeout(() => {
      logger.error("Shutdown timed out, closing remaining connections", { timeoutMs });
      forcedExit = true;
      server.closeAllConnections();
      exit(1);
    }, timeoutMs);
    forceExitTimer.unref();

    try {
      await closeServer(server);
      await cleanup();
      if (forcedExit) return;
      logger.info("Shutdown complete");
      clearTimeout(forceExitTimer);
      exit(exitCode);
    } catch (failure) {
      if (forcedExit) return;
      logger.error("Shutdown failed", describeFailureForLog(failure));
      clearTimeout(forceExitTimer);
      exit(1);
    }
  };
}

export function registerShutdownTriggers(shutdown: (reason: string, exitCode?: number) => Promise<void>, logger: Logger) {
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("uncaughtException", (failure) => {
    logger.error("Uncaught exception", describeFailureForLog(failure));
    void shutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (failure) => {
    logger.error("Unhandled rejection", describeFailureForLog(failure));
    void shutdown("unhandledRejection", 1);
  });
}
