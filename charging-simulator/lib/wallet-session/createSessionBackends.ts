import {
  ACCEPTED_CHARGING_ASSETS,
  createChargingService,
  createFiberJsonRpcClient,
  createInMemorySessionStore,
  createSimulatedFiberNetwork,
  createWalletNodeGateway,
  type ChargingAsset,
  type ChargingServiceApi,
  type WalletFiberGateway,
  type WalletRepository,
} from "charging-app-api/core";
import { createHttpChargingServiceApi, createInProcessChargingServiceApi } from "./chargingServiceApis";
import type { PreviewControls } from "./walletSessionController";

export type FiberIntegrationMode = "simulated" | "node";

export type SessionBackends = {
  chargingServiceApi: ChargingServiceApi;
  walletGateway: WalletFiberGateway;
  previewControls?: PreviewControls;
  readWalletBalances: () => Record<string, bigint> | null;
  dispose: () => void;
};

const SIMULATED_SETTLEMENT_DELAY_MS = 2000;
const CHARGING_SERVICE_BASE_PATH = "/api/charging";
const NODE_PAYMENT_POLL_INTERVAL_MS = 1000;

export class WalletNodeNotConfiguredError extends Error {
  constructor() {
    super("This wallet has no Fiber node endpoint configured");
    this.name = "WalletNodeNotConfiguredError";
  }
}

export function readConfiguredFiberIntegrationMode(): FiberIntegrationMode {
  return process.env.NEXT_PUBLIC_FIBER_MODE === "node" ? "node" : "simulated";
}

export function createSessionBackends(options: {
  mode: FiberIntegrationMode;
  accountId: string;
  walletRepository: WalletRepository;
  assets?: readonly ChargingAsset[];
  onWalletBalancesChanged?: () => void;
}): SessionBackends {
  const { mode, accountId, walletRepository, assets = ACCEPTED_CHARGING_ASSETS, onWalletBalancesChanged } = options;

  if (mode === "simulated") {
    const network = createSimulatedFiberNetwork({
      accountId,
      walletRepository,
      settlementDelayMs: SIMULATED_SETTLEMENT_DELAY_MS,
      onWalletBalanceChanged: onWalletBalancesChanged,
    });
    const service = createChargingService({
      merchantGateway: network.merchantGateway,
      sessionStore: createInMemorySessionStore(),
    });
    const chargingServiceApi = createInProcessChargingServiceApi(service, accountId);
    return {
      chargingServiceApi,
      walletGateway: network.walletGateway,
      previewControls: chargingServiceApi,
      readWalletBalances: () => network.readWalletBalances(assets),
      dispose: service.dispose,
    };
  }

  return {
    chargingServiceApi: createHttpChargingServiceApi({ basePath: CHARGING_SERVICE_BASE_PATH, accountId }),
    walletGateway: createWalletNodeGateway({
      createRpcClient: () => {
        const { nodeRpcUrl } = walletRepository.loadOrCreateWalletForAccount(accountId);
        if (!nodeRpcUrl) throw new WalletNodeNotConfiguredError();
        return createFiberJsonRpcClient({ endpointUrl: nodeRpcUrl });
      },
      paymentPollIntervalMs: NODE_PAYMENT_POLL_INTERVAL_MS,
    }),
    readWalletBalances: () => null,
    dispose: () => undefined,
  };
}
