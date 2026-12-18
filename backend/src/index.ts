/**
 * Backend process entrypoint that initializes config, SQLite storage, Fiber adapter, worker loop, HTTP server, and graceful shutdown.
 */
import { loadConfig } from "./config.ts";
import { ChargeTapDatabase } from "./db.ts";
import { createChargingApi } from "./fiber/http/chargingApi.ts";
import { createMerchantChargingService } from "./fiber/chargingServiceFactory.ts";
import { LiveFiberAdapter, type LiveFiberNodeEndpoint } from "./fiber/live.ts";
import { MockFiberAdapter } from "./fiber/mock.ts";
import type { FiberClient } from "./fiber/types.ts";
import { createHttpServer } from "./http.ts";
import { SimulatedPortController } from "./port/controller.ts";
import { ChargeTapService } from "./service.ts";

function createFiberClient(config: ReturnType<typeof loadConfig>): FiberClient {
  if (config.fiberMode === "live") {
    const booths: Record<string, LiveFiberNodeEndpoint> = {};
    for (const port of config.ports) {
      booths[port.boothId] = {
        rpcUrl: port.rpcUrl,
        ...(port.rpcToken ? { token: port.rpcToken } : {}),
      };
    }
    return new LiveFiberAdapter({
      currency: config.fiberCurrency,
      payer: {
        rpcUrl: config.payerRpcUrl,
        ...(config.payerRpcToken ? { token: config.payerRpcToken } : {}),
      },
      booths,
    });
  }

  return new MockFiberAdapter({
    settleDelayMs: config.mockSettleDelayMs,
    feeShannons: config.mockFeeShannons,
    boothIds: [...new Set(config.ports.map((p) => p.boothId))],
  });
}

async function main(): Promise<void> {
  const config = loadConfig();
  const db = new ChargeTapDatabase(config.dbPath);
  db.seedPorts(config.ports);

  const fiber = createFiberClient(config);
  const portController = new SimulatedPortController();
  const service = new ChargeTapService({
    db,
    fiber,
    portController,
    config,
  });

  const chargingService = createMerchantChargingService(
    config,
    (failure) => console.error("[chargetap-backend] Background charging task failed:", failure),
    db,
  );
  const chargingApi = chargingService ? createChargingApi(chargingService) : null;

  await chargingService?.restoreTimers();
  if (config.enableLegacyPortsWorker) {
    service.startWorker();
  }
  const server = createHttpServer(service, config, chargingApi);

  server.listen(config.port, config.host, () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : config.port;
    console.log(
      `[chargetap-backend] listening on http://${config.host}:${port} (fiberMode=${config.fiberMode}, charging=${chargingService ? "enabled" : "disabled"}, legacyWorker=${config.enableLegacyPortsWorker ? "enabled" : "disabled"}, db=${config.dbPath})`,
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[chargetap-backend] received ${signal}, shutting down...`);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    chargingService?.dispose();
    await service.stopWorker();
    db.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error) => {
  console.error("[chargetap-backend] Fatal startup error:", error);
  process.exit(1);
});
