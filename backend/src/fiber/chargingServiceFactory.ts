/**
 * Builds the merchant Fiber charging service backed by SQLite session and username persistence.
 */
import { dirname, join } from "node:path";
import type { AppConfig } from "../config.ts";
import type { ChargeTapDatabase } from "../db.ts";
import { createFiberJsonRpcClient } from "./channel/jsonRpcClient.ts";
import { createMerchantNodeGateway } from "./channel/merchantNodeGateway.ts";
import {
  createChargingService,
  type ChargingBoothEndpoint,
  type ChargingService,
} from "./charging/chargingService.ts";
import { createInMemorySessionStore } from "./charging/sessionStore.ts";
import { createSqliteSessionStore } from "./charging/sqliteSessionStore.ts";
import { createSqliteUsernameDirectory } from "./charging/sqliteUsernameDirectory.ts";
import { createUsernameDirectory } from "./charging/usernameDirectory.ts";

export function createMerchantChargingService(
  config: AppConfig,
  reportBackgroundFailure: (failure: unknown) => void,
  db?: ChargeTapDatabase,
): ChargingService | null {
  const merchant = config.chargingMerchant;
  if (!merchant) return null;
  const legacyFilePath = join(dirname(config.dbPath), "usernames.json");
  const connection = db?.getConnection();
  const hubGateway = createMerchantNodeGateway({
    rpcClient: createFiberJsonRpcClient({ endpointUrl: merchant.rpcUrl, bearerToken: merchant.rpcToken }),
    publicPeerAddress: merchant.peerAddress,
    invoiceCurrency: config.fiberCurrency,
  });

  const booths: ChargingBoothEndpoint[] | undefined = config.chargingBooths?.map((booth) => ({
    id: booth.id,
    label: booth.label,
    routed: booth.routed,
    invoiceGateway:
      booth.rpcUrl === merchant.rpcUrl
        ? hubGateway
        : createMerchantNodeGateway({
            rpcClient: createFiberJsonRpcClient({
              endpointUrl: booth.rpcUrl,
              bearerToken: booth.rpcToken,
            }),
            publicPeerAddress: merchant.peerAddress,
            invoiceCurrency: config.fiberCurrency,
          }),
  }));

  return createChargingService({
    sessionStore: connection ? createSqliteSessionStore(connection) : createInMemorySessionStore(),
    usernameDirectory: connection
      ? createSqliteUsernameDirectory(connection, { legacyFilePath })
      : createUsernameDirectory({ filePath: legacyFilePath }),
    merchantGateway: hubGateway,
    booths,
    timing: merchant.timing,
    onBackgroundFailure: reportBackgroundFailure,
  });
}
