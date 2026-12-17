import { createChargingService, type ChargingServiceTiming } from "../src/core/charging-service/chargingService";
import type { ChargingSessionView } from "../src/core/charging-service/contract";
import { createInMemorySessionStore } from "../src/core/charging-service/sessionStore";
import { CKB_ASSET } from "../src/core/fiber/assets";
import { createSimulatedFiberNetwork, SIMULATED_WALLET_NODE_PUBLIC_KEY } from "../src/core/fiber/simulatedFiberNetwork";
import { readWalletBalance } from "../src/core/fiber/walletBalances";
import type { Wallet, WalletRepository } from "../src/core/fiber/types";

export const ACCOUNT_ID = "account-under-test";
export const SHANNONS_PER_CKB = 100_000_000n;
export const FAST_SERVICE_TIMING: Partial<ChargingServiceTiming> = {
  idleChannelCloseDelayMs: 30,
  renewalLeadMs: 59_990,
};

function createInMemoryWalletRepository(): WalletRepository {
  const walletsByAccountId = new Map<string, Wallet>();
  return {
    loadOrCreateWalletForAccount(accountId) {
      const existingWallet = walletsByAccountId.get(accountId);
      if (existingWallet) return existingWallet;
      const fundedWallet: Wallet = {
        id: `wallet-${accountId}`,
        accountId,
        nodeRpcUrl: null,
        balances: { ckb: (1000n * SHANNONS_PER_CKB).toString() },
      };
      walletsByAccountId.set(accountId, fundedWallet);
      return fundedWallet;
    },
    saveWallet(wallet) {
      walletsByAccountId.set(wallet.accountId, wallet);
    },
  };
}

export function createServiceHarness(timing: Partial<ChargingServiceTiming> = FAST_SERVICE_TIMING) {
  const walletRepository = createInMemoryWalletRepository();
  const network = createSimulatedFiberNetwork({ accountId: ACCOUNT_ID, walletRepository, settlementDelayMs: 5 });
  const service = createChargingService({
    merchantGateway: network.merchantGateway,
    sessionStore: createInMemorySessionStore(),
    timing,
    onBackgroundFailure: (failure) => {
      throw failure;
    },
  });

  async function startSession(mode: "fixed-time" | "continuous" | "tap-to-extend", requestedMinutes: number) {
    return service.startSession(ACCOUNT_ID, {
      walletNodePublicKey: SIMULATED_WALLET_NODE_PUBLIC_KEY,
      mode,
      requestedMinutes,
      assetId: CKB_ASSET.id,
    });
  }

  async function performPendingWalletAction(view: ChargingSessionView): Promise<void> {
    const action = view.pendingAction;
    if (!action) throw new Error("The service asked the wallet for nothing");
    if (action.type === "pay-invoice") {
      await network.walletGateway.payInvoice(action.invoiceAddress, { timeoutMs: 1000 });
      return;
    }
    await network.walletGateway.openChannel({
      merchant: action.merchant,
      asset: CKB_ASSET,
      fundingAmount: BigInt(action.fundingAmount),
    });
  }

  async function settleSession(view: ChargingSessionView): Promise<ChargingSessionView> {
    let current = view;
    while (current.pendingAction) {
      await performPendingWalletAction(current);
      current = await service.readSession(ACCOUNT_ID, current.sessionId);
    }
    return current;
  }

  const walletBalanceInCkb = () =>
    readWalletBalance(walletRepository.loadOrCreateWalletForAccount(ACCOUNT_ID), CKB_ASSET.id) / SHANNONS_PER_CKB;

  return { service, network, startSession, settleSession, performPendingWalletAction, walletBalanceInCkb };
}
