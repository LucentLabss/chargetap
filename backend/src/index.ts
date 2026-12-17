/**
 * Backend process entrypoint that initializes config, SQLite storage, Fiber adapter, worker loop, HTTP server, and graceful shutdown.
 */
import { loadConfig } from "./config.ts";
import { ChargeTapDatabase } from "./db.ts";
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

function main(): void {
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

  service.startWorker();
  const server = createHttpServer(service, config);

  server.listen(config.port, config.host, () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : config.port;
    console.log(
      `[chargetap-backend] listening on http://${config.host}:${port} (fiberMode=${config.fiberMode}, db=${config.dbPath})`,
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[chargetap-backend] received ${signal}, shutting down...`);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await service.stopWorker();
    db.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main();
