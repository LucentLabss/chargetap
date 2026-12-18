import { CKB_ASSET } from "../../src/fiber/channel/assets.ts";
import {
  createChargingService,
  type ChargingServiceTiming,
} from "../../src/fiber/charging/chargingService.ts";
import type { ChargingSessionView } from "../../src/fiber/charging/contract.ts";
import { createInMemorySessionStore } from "../../src/fiber/charging/sessionStore.ts";
import { createFakeFiberNetwork, FAKE_WALLET_NODE_PUBLIC_KEY } from "./fakeFiberNetwork.ts";

export const ACCOUNT_ID = "account-under-test";
export const SHANNONS_PER_CKB = 100_000_000n;
export const STARTING_WALLET_BALANCE_IN_CKB = 1000n;

export const TEST_IDLE_CHANNEL_CLOSE_DELAY_MS = 30_000;

export function createChargingServiceHarness(timing: Partial<ChargingServiceTiming> = {}) {
  const network = createFakeFiberNetwork({ [CKB_ASSET.id]: STARTING_WALLET_BALANCE_IN_CKB * SHANNONS_PER_CKB });
  const service = createChargingService({
    merchantGateway: network.merchantGateway,
    sessionStore: createInMemorySessionStore(),
    timing: { idleChannelCloseDelayMs: TEST_IDLE_CHANNEL_CLOSE_DELAY_MS, ...timing },
    onBackgroundFailure: (failure) => {
      throw failure;
    },
  });

  function startSession(mode: "fixed-time" | "continuous" | "tap-to-extend", requestedMinutes: number, batteryMinutes?: number) {
    return service.startSession(ACCOUNT_ID, {
      walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
      mode,
      requestedMinutes,
      batteryMinutes,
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

  const walletBalanceInCkb = () => network.readWalletBalance(CKB_ASSET.id) / SHANNONS_PER_CKB;

  return { service, network, startSession, settleSession, performPendingWalletAction, walletBalanceInCkb };
}
