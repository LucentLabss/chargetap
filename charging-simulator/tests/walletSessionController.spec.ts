import { expect, test } from "playwright/test";
import {
  CKB_ASSET,
  createChargingService,
  createInMemorySessionStore,
  createSimulatedFiberNetwork,
  readWalletBalance,
} from "charging-app-api/core";
import { fundWallet } from "../lib/wallet-session/walletFunding";
import { createLocalStorageWalletRepository } from "../lib/wallet-session/walletRepository";
import { createInProcessChargingServiceApi } from "../lib/wallet-session/chargingServiceApis";
import {
  createWalletSessionController,
  INITIAL_CHARGING_SESSION_SNAPSHOT,
  type ChargingSessionSnapshot,
} from "../lib/wallet-session/walletSessionController";

const ACCOUNT_ID = "account-under-test";
const SHANNONS_PER_CKB = 100_000_000n;

function createFakeStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

function createWalletHarness() {
  const walletRepository = createLocalStorageWalletRepository(createFakeStorage());
  fundWallet({ walletRepository, accountId: ACCOUNT_ID, asset: CKB_ASSET, wholeUnits: 1000 });
  const network = createSimulatedFiberNetwork({ accountId: ACCOUNT_ID, walletRepository, settlementDelayMs: 5 });
  const service = createChargingService({
    merchantGateway: network.merchantGateway,
    sessionStore: createInMemorySessionStore(),
    timing: { idleChannelCloseDelayMs: 30, renewalLeadMs: 59_990 },
  });
  const chargingServiceApi = createInProcessChargingServiceApi(service, ACCOUNT_ID);
  let latest: ChargingSessionSnapshot = INITIAL_CHARGING_SESSION_SNAPSHOT;
  const controller = createWalletSessionController({
    chargingServiceApi,
    walletGateway: network.walletGateway,
    previewControls: chargingServiceApi,
    onSnapshotChange: (snapshot) => (latest = snapshot),
    timing: { pollIntervalMs: 5 },
  });
  const waitUntil = (predicate: (snapshot: ChargingSessionSnapshot) => boolean) =>
    expect.poll(() => predicate(latest), { timeout: 3000 }).toBe(true);
  const walletBalanceInCkb = () =>
    readWalletBalance(walletRepository.loadOrCreateWalletForAccount(ACCOUNT_ID), CKB_ASSET.id) / SHANNONS_PER_CKB;
  return {
    controller,
    snapshot: () => latest,
    waitUntil,
    walletBalanceInCkb,
    dispose: () => {
      controller.dispose();
      service.dispose();
    },
  };
}

test("carries a session from the wallet's first tap to paid time", async () => {
  const { controller, snapshot, waitUntil, walletBalanceInCkb, dispose } = createWalletHarness();
  const started = controller.startSession({ mode: "tap-to-extend", requestedMinutes: 1, asset: CKB_ASSET });
  expect(snapshot().paymentPending).toBe(true);
  await started;
  expect(snapshot().paymentPending).toBe(false);
  expect(snapshot().channelPhase).toBe("ready");
  expect((snapshot().paidUntilEpochMs ?? 0) - Date.now()).toBeGreaterThan(59_000);
  expect(walletBalanceInCkb()).toBe(1000n - 111n);

  const firstPaidUntil = snapshot().paidUntilEpochMs ?? 0;
  await controller.extendByOneMinute();
  await waitUntil((current) => (current.paidUntilEpochMs ?? 0) > firstPaidUntil);
  expect((snapshot().paidUntilEpochMs ?? 0) - firstPaidUntil).toBe(60_000);
  dispose();
});

test("surfaces a wallet that cannot fund the channel", async () => {
  const { controller, snapshot, dispose } = createWalletHarness();
  await controller.startSession({ mode: "continuous", requestedMinutes: 2000, asset: CKB_ASSET });
  expect(snapshot().failureMessage).toMatch(/insufficient/i);
  expect(snapshot().paymentPending).toBe(false);
  expect(snapshot().paidUntilEpochMs).toBeNull();
  dispose();
});

test("keeps renewing a continuous session until it is stopped", async () => {
  const { controller, snapshot, waitUntil, dispose } = createWalletHarness();
  await controller.startSession({ mode: "continuous", requestedMinutes: 1, asset: CKB_ASSET });
  const firstPaidUntil = snapshot().paidUntilEpochMs ?? 0;
  await waitUntil((current) => (current.paidUntilEpochMs ?? 0) >= firstPaidUntil + 60_000);
  await controller.stopFutureCharges();
  expect(snapshot().stopped).toBe(true);
  const paidUntilAfterStop = snapshot().paidUntilEpochMs;
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(snapshot().paidUntilEpochMs).toBe(paidUntilAfterStop);
  dispose();
});

test("marks paid time expired and forgets the session on reset", async () => {
  const { controller, snapshot, waitUntil, dispose } = createWalletHarness();
  await controller.startSession({ mode: "fixed-time", requestedMinutes: 1, asset: CKB_ASSET });
  await controller.expirePaidTimeNow();
  await waitUntil((current) => current.paidTimeExpired);
  controller.reset();
  expect(snapshot().paidUntilEpochMs).toBeNull();
  expect(snapshot().paidTimeExpired).toBe(false);
  dispose();
});
