import { expect, test } from "playwright/test";
import { CKB_ASSET, type ChargingServiceApi } from "@fiber/wallet";
import { createChargingService } from "../../backend/src/fiber/charging/chargingService";
import { createInMemorySessionStore } from "../../backend/src/fiber/charging/sessionStore";
import { createFakeFiberNetwork } from "../../backend/test/support/fakeFiberNetwork";
import {
  createWalletSessionController,
  INITIAL_CHARGING_SESSION_SNAPSHOT,
  type ChargingSessionSnapshot,
} from "../lib/wallet-session/walletSessionController";

const ACCOUNT_ID = "account-under-test";
const SHANNONS_PER_CKB = 100_000_000n;
const ONE_MINUTE_MS = 60_000;

function createWalletHarness(options: { serviceClockOffsetMs?: number; walletCkb?: bigint } = {}) {
  const network = createFakeFiberNetwork({ [CKB_ASSET.id]: (options.walletCkb ?? 1000n) * SHANNONS_PER_CKB });
  const service = createChargingService({
    merchantGateway: network.merchantGateway,
    sessionStore: createInMemorySessionStore(),
    timing: { idleChannelCloseDelayMs: 30, renewalLeadMs: ONE_MINUTE_MS - 10 },
    now: () => Date.now() + (options.serviceClockOffsetMs ?? 0),
  });
  const chargingServiceApi: ChargingServiceApi = {
    startSession: (request) => service.startSession(ACCOUNT_ID, request),
    readSession: (sessionId) => service.readSession(ACCOUNT_ID, sessionId),
    extendSession: (sessionId) => service.extendSession(ACCOUNT_ID, sessionId),
    stopSession: (sessionId, reason) => service.stopSession(ACCOUNT_ID, sessionId, reason),
  };
  let latest: ChargingSessionSnapshot = INITIAL_CHARGING_SESSION_SNAPSHOT;
  const controller = createWalletSessionController({
    chargingServiceApi,
    walletGateway: network.walletGateway,
    onSnapshotChange: (snapshot) => (latest = snapshot),
    timing: { pollIntervalMs: 5 },
  });
  const waitUntil = (predicate: (snapshot: ChargingSessionSnapshot) => boolean) =>
    expect.poll(() => predicate(latest), { timeout: 3000 }).toBe(true);
  const walletBalanceInCkb = () => network.readWalletBalance(CKB_ASSET.id) / SHANNONS_PER_CKB;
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
  expect((snapshot().paidUntilEpochMs ?? 0) - firstPaidUntil).toBe(ONE_MINUTE_MS);
  dispose();
});

test("surfaces a wallet that cannot fund the channel", async () => {
  const { controller, snapshot, dispose } = createWalletHarness({ walletCkb: 100n });
  await controller.startSession({ mode: "continuous", requestedMinutes: 60, asset: CKB_ASSET });
  expect(snapshot().failureMessage).toMatch(/insufficient/i);
  expect(snapshot().paymentPending).toBe(false);
  expect(snapshot().paidUntilEpochMs).toBeNull();
  dispose();
});

test("keeps renewing a continuous session until it is stopped", async () => {
  const { controller, snapshot, waitUntil, dispose } = createWalletHarness();
  await controller.startSession({ mode: "continuous", requestedMinutes: 1, asset: CKB_ASSET });
  const firstPaidUntil = snapshot().paidUntilEpochMs ?? 0;
  await waitUntil((current) => (current.paidUntilEpochMs ?? 0) >= firstPaidUntil + ONE_MINUTE_MS);
  await controller.stopFutureCharges();
  expect(snapshot().stopped).toBe(true);
  expect(snapshot().paidTimeExpired).toBe(true);
  const paidUntilAfterStop = snapshot().paidUntilEpochMs;
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(snapshot().paidUntilEpochMs).toBe(paidUntilAfterStop);
  dispose();
});

test("marks paid time expired and forgets the session on reset", async () => {
  const { controller, snapshot, waitUntil, dispose } = createWalletHarness({ serviceClockOffsetMs: -2 * ONE_MINUTE_MS });
  await controller.startSession({ mode: "fixed-time", requestedMinutes: 1, asset: CKB_ASSET });
  await waitUntil((current) => current.paidTimeExpired);
  controller.reset();
  expect(snapshot().paidUntilEpochMs).toBeNull();
  expect(snapshot().paidTimeExpired).toBe(false);
  dispose();
});
