import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { InvalidChargingRequestError, SessionNotFoundError } from "../../src/fiber/charging/errors.ts";
import { FAKE_WALLET_NODE_PUBLIC_KEY } from "../support/fakeFiberNetwork.ts";
import {
  ACCOUNT_ID,
  createChargingServiceHarness,
  SHANNONS_PER_CKB,
  STARTING_WALLET_BALANCE_IN_CKB,
  TEST_IDLE_CHANNEL_CLOSE_DELAY_MS,
} from "../support/chargingServiceHarness.ts";
import { waitUntil } from "../support/waitUntil.ts";

const ONE_MINUTE_MS = 60_000;
const IDLE_CLOSE_DELAY_MS = TEST_IDLE_CHANNEL_CLOSE_DELAY_MS;

async function settleAsyncWork(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
}

afterEach(() => {
  mock.timers.reset();
});

function freezeClockAndTimers() {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 0, 1) });
}

test("asks the wallet to open a channel sized from the quote, then to pay the first invoice", async () => {
  freezeClockAndTimers();
  const { service, startSession, performPendingWalletAction, walletBalanceInCkb } = createChargingServiceHarness();
  const started = await startSession("tap-to-extend", 1);
  assert.equal(started.phase, "preparing");
  assert.equal(started.channelPhase, "opening");
  assert.equal(started.pendingAction?.type, "open-channel");
  assert.equal(
    started.pendingAction?.type === "open-channel" && started.pendingAction.fundingAmount,
    (111n * SHANNONS_PER_CKB).toString(),
  );

  await performPendingWalletAction(started);
  const invoiced = await service.readSession(ACCOUNT_ID, started.sessionId);
  assert.equal(invoiced.phase, "awaiting-payment");
  assert.equal(invoiced.pendingAction?.type, "pay-invoice");
  assert.equal(invoiced.paidUntilEpochMs, null);

  await performPendingWalletAction(invoiced);
  const paid = await service.readSession(ACCOUNT_ID, started.sessionId);
  assert.equal(paid.phase, "idle");
  assert.equal(paid.pendingAction, null);
  assert.equal(paid.paidUntilEpochMs, Date.now() + ONE_MINUTE_MS);
  assert.equal(paid.channelSpendableBalance, (10n * SHANNONS_PER_CKB).toString());
  assert.equal(walletBalanceInCkb(), STARTING_WALLET_BALANCE_IN_CKB - 111n);
  service.dispose();
});

test("does not ask for a second channel while the first is still being opened", async () => {
  freezeClockAndTimers();
  const { service, startSession } = createChargingServiceHarness();
  const started = await startSession("fixed-time", 1);
  const readAgain = await service.readSession(ACCOUNT_ID, started.sessionId);
  assert.equal(readAgain.pendingAction?.actionId, started.pendingAction?.actionId);
  service.dispose();
});

test("an extension charges exactly one more minute from the channel", async () => {
  freezeClockAndTimers();
  const { service, startSession, settleSession } = createChargingServiceHarness();
  const paid = await settleSession(await startSession("tap-to-extend", 1));
  const extended = await settleSession(await service.extendSession(ACCOUNT_ID, paid.sessionId));
  assert.equal((extended.paidUntilEpochMs ?? 0) - (paid.paidUntilEpochMs ?? 0), ONE_MINUTE_MS);
  assert.equal(extended.channelSpendableBalance, (9n * SHANNONS_PER_CKB).toString());
  assert.equal(extended.paidMinutes, 2);
  assert.equal(extended.totalCharged, (2n * SHANNONS_PER_CKB).toString());
  service.dispose();
});

test("refunds the unused balance and reserve when the idle channel is closed", async () => {
  freezeClockAndTimers();
  const { service, startSession, settleSession, walletBalanceInCkb } = createChargingServiceHarness();
  const paid = await settleSession(await startSession("tap-to-extend", 1));
  await settleSession(await service.extendSession(ACCOUNT_ID, paid.sessionId));
  assert.equal(walletBalanceInCkb(), STARTING_WALLET_BALANCE_IN_CKB - 111n);

  mock.timers.tick(2 * ONE_MINUTE_MS);
  await settleAsyncWork();
  mock.timers.tick(IDLE_CLOSE_DELAY_MS);
  await waitUntil(() => walletBalanceInCkb() === STARTING_WALLET_BALANCE_IN_CKB - 2n);
  service.dispose();
});

test("a new session reuses an open channel that can cover the first charge", async () => {
  freezeClockAndTimers();
  const { service, startSession, settleSession, walletBalanceInCkb } = createChargingServiceHarness();
  const first = await settleSession(await startSession("tap-to-extend", 1));
  mock.timers.tick(ONE_MINUTE_MS);

  const second = await startSession("tap-to-extend", 1);
  assert.equal(second.pendingAction?.type, "pay-invoice");
  assert.equal(walletBalanceInCkb(), STARTING_WALLET_BALANCE_IN_CKB - 111n);
  assert.notEqual(second.sessionId, first.sessionId);
  service.dispose();
});

test("closes a channel that cannot cover the first charge and asks for a fresh one", async () => {
  freezeClockAndTimers();
  const { service, startSession, settleSession, walletBalanceInCkb } = createChargingServiceHarness();
  const first = await settleSession(await startSession("fixed-time", 2));
  mock.timers.tick(ONE_MINUTE_MS - 15_000);
  const renewed = await settleSession(await service.readSession(ACCOUNT_ID, first.sessionId));
  assert.equal(renewed.channelSpendableBalance, "0");
  mock.timers.tick(ONE_MINUTE_MS + 15_000);

  const second = await startSession("fixed-time", 1);
  assert.equal(second.pendingAction, null);
  const reopening = await service.readSession(ACCOUNT_ID, second.sessionId);
  assert.equal(reopening.pendingAction?.type, "open-channel");
  assert.equal(
    reopening.pendingAction?.type === "open-channel" && reopening.pendingAction.fundingAmount,
    (101n * SHANNONS_PER_CKB).toString(),
  );
  assert.equal(walletBalanceInCkb(), STARTING_WALLET_BALANCE_IN_CKB - 2n);
  service.dispose();
});

test("stopping keeps paid time and refuses further extensions", async () => {
  freezeClockAndTimers();
  const { service, startSession, settleSession } = createChargingServiceHarness();
  const paid = await settleSession(await startSession("tap-to-extend", 1));
  const stopped = await service.stopSession(ACCOUNT_ID, paid.sessionId);
  const extendedAfterStop = await service.extendSession(ACCOUNT_ID, paid.sessionId);
  assert.equal(stopped.stopped, true);
  assert.equal(extendedAfterStop.paidUntilEpochMs, paid.paidUntilEpochMs);
  assert.equal(extendedAfterStop.pendingAction, null);
  service.dispose();
});

test("continuous sessions raise the next invoice shortly before paid time runs out", async () => {
  freezeClockAndTimers();
  const { service, startSession, settleSession } = createChargingServiceHarness();
  const paid = await settleSession(await startSession("continuous", 1));
  mock.timers.tick(ONE_MINUTE_MS - 15_000);
  await waitUntil(
    async () => (await service.readSession(ACCOUNT_ID, paid.sessionId)).pendingAction?.type === "pay-invoice",
  );
  service.dispose();
});

test("a stopped continuous session raises no further invoices", async () => {
  freezeClockAndTimers();
  const { service, startSession, settleSession } = createChargingServiceHarness();
  const paid = await settleSession(await startSession("continuous", 1));
  const stopped = await service.stopSession(ACCOUNT_ID, paid.sessionId);
  assert.equal(stopped.paidUntilEpochMs, Date.now());
  mock.timers.tick(ONE_MINUTE_MS);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((await service.readSession(ACCOUNT_ID, paid.sessionId)).pendingAction, null);
  service.dispose();
});

test("fixed time bills one minute at a time and never exceeds the requested duration", async () => {
  freezeClockAndTimers();
  const { service, startSession, settleSession } = createChargingServiceHarness();
  const first = await settleSession(await startSession("fixed-time", 2));
  assert.equal(first.paidMinutes, 1);
  assert.equal(first.totalCharged, SHANNONS_PER_CKB.toString());
  assert.equal((await service.extendSession(ACCOUNT_ID, first.sessionId)).pendingAction, null);
  mock.timers.tick(45_000);
  const second = await settleSession(await service.readSession(ACCOUNT_ID, first.sessionId));
  assert.equal(second.paidMinutes, 2);
  assert.equal(second.paidUntilEpochMs, first.paidUntilEpochMs! + ONE_MINUTE_MS);
  mock.timers.tick(2 * ONE_MINUTE_MS);
  const expired = await service.readSession(ACCOUNT_ID, first.sessionId);
  assert.equal(expired.pendingAction, null);
  assert.equal(expired.totalCharged, (2n * SHANNONS_PER_CKB).toString());
  service.dispose();
});

for (const mode of ["fixed-time", "continuous"] as const) {
  test(`${mode} avoids a renewal beyond the battery limit and can stop early at full`, async () => {
    freezeClockAndTimers();
    const { service, startSession, settleSession } = createChargingServiceHarness();
    const paid = await settleSession(await startSession(mode, 5, 1));
    mock.timers.tick(45_000);
    const beforeExpiry = await service.readSession(ACCOUNT_ID, paid.sessionId);
    assert.equal(beforeExpiry.pendingAction, null);
    const stopped = await service.stopSession(ACCOUNT_ID, paid.sessionId, "battery-full");
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.paidUntilEpochMs, Date.now());
    assert.equal(stopped.totalCharged, SHANNONS_PER_CKB.toString());
    service.dispose();
  });
}

test("continuous charging stops renewing when the channel cannot fund the next minute", async () => {
  freezeClockAndTimers();
  const { service, startSession, settleSession } = createChargingServiceHarness();
  const fixed = await settleSession(await startSession("fixed-time", 2));
  await service.stopSession(ACCOUNT_ID, fixed.sessionId);
  mock.timers.tick(ONE_MINUTE_MS);
  const continuous = await settleSession(await startSession("continuous", 1));
  assert.equal(continuous.channelSpendableBalance, "0");
  mock.timers.tick(45_000);
  const insufficient = await service.readSession(ACCOUNT_ID, continuous.sessionId);
  assert.match(insufficient.failureMessage ?? "", /balance is too low/);
  assert.equal(insufficient.pendingAction, null);
  assert.equal(insufficient.paidUntilEpochMs, continuous.paidUntilEpochMs);
  mock.timers.tick(ONE_MINUTE_MS);
  const expired = await service.readSession(ACCOUNT_ID, continuous.sessionId);
  assert.equal(expired.totalCharged, SHANNONS_PER_CKB.toString());
  assert.equal(expired.pendingAction, null);
  service.dispose();
});

test("fails the session when the wallet never opens the channel", async () => {
  freezeClockAndTimers();
  const { service, startSession } = createChargingServiceHarness({ channelOpenTimeoutMs: 20_000 });
  const started = await startSession("fixed-time", 1);
  mock.timers.tick(21_000);
  const timedOut = await service.readSession(ACCOUNT_ID, started.sessionId);
  assert.match(timedOut.failureMessage ?? "", /did not open the channel/);
  assert.equal(timedOut.phase, "idle");
  service.dispose();
});

test("hides sessions from other accounts", async () => {
  freezeClockAndTimers();
  const { service, startSession } = createChargingServiceHarness();
  const started = await startSession("fixed-time", 1);
  await assert.rejects(service.readSession("another-account", started.sessionId), SessionNotFoundError);
  service.dispose();
});

test("rejects invalid requests before touching the merchant node", async () => {
  const { service } = createChargingServiceHarness();
  const valid = {
    walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
    mode: "fixed-time",
    requestedMinutes: 1,
    assetId: "ckb",
  } as const;
  for (const invalid of [
    { ...valid, assetId: "doge" },
    { ...valid, mode: "turbo" as never },
    { ...valid, requestedMinutes: 0 },
    { ...valid, walletNodePublicKey: "" },
    { ...valid, walletNodePublicKey: "03aa" },
  ]) {
    await assert.rejects(service.startSession(ACCOUNT_ID, invalid), InvalidChargingRequestError);
  }
  service.dispose();
});
