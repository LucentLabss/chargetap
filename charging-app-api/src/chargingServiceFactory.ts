import { createChargingService, createFiberJsonRpcClient, createInMemorySessionStore, createMerchantNodeGateway } from "./core";
import type { ChargingService, SessionStore } from "./core";
import type { ServerConfiguration } from "./config/serverConfiguration";
import { describeFailureForLog, type Logger } from "./logger";

export function createMerchantChargingService(
  configuration: ServerConfiguration,
  logger: Logger,
  sessionStore: SessionStore = createInMemorySessionStore(),
): ChargingService {
  return createChargingService({
    sessionStore,
    merchantGateway: createMerchantNodeGateway({
      rpcClient: createFiberJsonRpcClient({
        endpointUrl: configuration.merchantRpcUrl,
        bearerToken: configuration.merchantRpcAuthToken,
      }),
      publicPeerAddress: configuration.merchantPeerAddress,
      invoiceCurrency: configuration.invoiceCurrency,
    }),
    onBackgroundFailure: (failure) => logger.error("Background charging task failed", describeFailureForLog(failure)),
  });
}
