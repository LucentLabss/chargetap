import { dirname, join } from "node:path";
import type { AppConfig } from "../config.ts";
import { createFiberJsonRpcClient } from "./channel/jsonRpcClient.ts";
import { createMerchantNodeGateway } from "./channel/merchantNodeGateway.ts";
import { createChargingService, type ChargingService } from "./charging/chargingService.ts";
import { createUsernameDirectory } from "./charging/usernameDirectory.ts";
import { createInMemorySessionStore } from "./charging/sessionStore.ts";

export function createMerchantChargingService(
  config: AppConfig,
  reportBackgroundFailure: (failure: unknown) => void,
): ChargingService | null {
  const merchant = config.chargingMerchant;
  if (!merchant) return null;
  return createChargingService({
    sessionStore: createInMemorySessionStore(),
    usernameDirectory: createUsernameDirectory({ filePath: join(dirname(config.dbPath), "usernames.json") }),
    merchantGateway: createMerchantNodeGateway({
      rpcClient: createFiberJsonRpcClient({ endpointUrl: merchant.rpcUrl, bearerToken: merchant.rpcToken }),
      publicPeerAddress: merchant.peerAddress,
      invoiceCurrency: config.fiberCurrency,
    }),
    timing: merchant.timing,
    onBackgroundFailure: reportBackgroundFailure,
  });
}
