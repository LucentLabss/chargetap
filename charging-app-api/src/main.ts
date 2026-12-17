import { createApp } from "./app";
import { createMerchantChargingService } from "./chargingServiceFactory";
import { loadEnvironmentFileIfPresent } from "./config/loadEnvironmentFile";
import { loadServerConfiguration, ServerConfigurationError } from "./config/serverConfiguration";
import { consoleLogger, describeFailureForLog } from "./logger";
import { resolveAccountIdFromHeader } from "./middleware/requireAccount";
import { createGracefulShutdown, registerShutdownTriggers } from "./shutdown";

function main() {
  const logger = consoleLogger;
  loadEnvironmentFileIfPresent();
  let configuration;
  try {
    configuration = loadServerConfiguration();
  } catch (failure) {
    if (!(failure instanceof ServerConfigurationError)) throw failure;
    logger.error("Invalid configuration", describeFailureForLog(failure));
    process.exit(1);
  }

  const chargingService = createMerchantChargingService(configuration, logger);
  let shuttingDown = false;
  const app = createApp({
    chargingService,
    resolveAccountId: resolveAccountIdFromHeader,
    logger,
    isShuttingDown: () => shuttingDown,
  });

  const server = app.listen(configuration.port, configuration.host, () => {
    logger.info("charging-app-api listening", { host: configuration.host, port: configuration.port });
  });

  const shutdown = createGracefulShutdown({
    server,
    timeoutMs: configuration.shutdownTimeoutMs,
    logger,
    cleanup: () => chargingService.dispose(),
  });
  registerShutdownTriggers((reason, exitCode) => {
    shuttingDown = true;
    return shutdown(reason, exitCode);
  }, logger);
}

main();
