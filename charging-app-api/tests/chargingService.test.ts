import { expect, test } from "vitest";
import { SessionNotFoundError, InvalidChargingRequestError } from "../src/core";
import { SIMULATED_WALLET_NODE_PUBLIC_KEY } from "../src/core/fiber/simulatedFiberNetwork";
import { ACCOUNT_ID, createServiceHarness, SHANNONS_PER_CKB } from "./serviceHarness";

test("asks the wallet to open a channel sized from the quote, then to pay the first invoice", async () => {
  const { service, startSession, performPendingWalletAction, walletBalanceInCkb } = createServiceHarness();
  const started = await startSession("tap-to-extend", 1);
  expect(started.phase).toBe("preparing");
  expect(started.channelPhase).toBe("opening");
  expect(started.pendingAction).toMatchObject({ type: "open-channel", fundingAmount: (111n * SHANNONS_PER_CKB).toString() });

  await performPendingWalletAction(started);
  const invoiced = await service.readSession(ACCOUNT_ID, started.sessionId);
  expect(invoiced.phase).toBe("awaiting-payment");
  expect(invoiced.pendingAction?.type).toBe("pay-invoice");
  expect(invoiced.paidUntilEpochMs).toBeNull();

  await performPendingWalletAction(invoiced);
  const paid = await service.readSession(ACCOUNT_ID, started.sessionId);
  expect(paid.phase).toBe("idle");
  expect(paid.pendingAction).toBeNull();
  expect((paid.paidUntilEpochMs ?? 0) - Date.now()).toBeGreaterThan(59_000);
  expect(paid.channelSpendableBalance).toBe((10n * SHANNONS_PER_CKB).toString());
  expect(walletBalanceInCkb()).toBe(1000n - 111n);
  service.dispose();
});

test("does not ask for a second channel while the first is still being opened", async () => {
  const { service, startSession } = createServiceHarness();
  const started = await startSession("fixed-time", 1);
  const readAgain = await service.readSession(ACCOUNT_ID, started.sessionId);
  expect(readAgain.pendingAction?.actionId).toBe(started.pendingAction?.actionId);
  service.dispose();
});

test("an extension charges exactly one more minute from the channel", async () => {
  const { service, startSession, settleSession } = createServiceHarness();
  const paid = await settleSession(await startSession("tap-to-extend", 1));
  const extended = await settleSession(await service.extendSession(ACCOUNT_ID, paid.sessionId));
  expect((extended.paidUntilEpochMs ?? 0) - (paid.paidUntilEpochMs ?? 0)).toBe(60_000);
  expect(extended.channelSpendableBalance).toBe((9n * SHANNONS_PER_CKB).toString());
  service.dispose();
});

test("refunds the unused balance and reserve when the idle channel is closed", async () => {
  const { service, startSession, settleSession, walletBalanceInCkb } = createServiceHarness();
  const paid = await settleSession(await startSession("tap-to-extend", 1));
  await settleSession(await service.extendSession(ACCOUNT_ID, paid.sessionId));
  await service.expirePaidTimeNow(ACCOUNT_ID, paid.sessionId);
  await expect.poll(walletBalanceInCkb, { timeout: 2000 }).toBe(1000n - 2n);
  service.dispose();
});

test("a new session reuses an open channel that can cover the first charge", async () => {
  const { service, startSession, performPendingWalletAction, walletBalanceInCkb } = createServiceHarness();
  const first = await startSession("tap-to-extend", 1);
  await performPendingWalletAction(first);
  await performPendingWalletAction(await service.readSession(ACCOUNT_ID, first.sessionId));
  await service.expirePaidTimeNow(ACCOUNT_ID, first.sessionId);

  const second = await startSession("tap-to-extend", 1);
  expect(second.pendingAction?.type).toBe("pay-invoice");
  expect(walletBalanceInCkb()).toBe(1000n - 111n);
  service.dispose();
});

test("closes a channel that cannot cover the first charge and asks for a fresh one", async () => {
  const { service, startSession, settleSession, walletBalanceInCkb } = createServiceHarness();
  const first = await settleSession(await startSession("fixed-time", 2));
  expect(first.channelSpendableBalance).toBe("0");
  await service.expirePaidTimeNow(ACCOUNT_ID, first.sessionId);

  const second = await startSession("fixed-time", 1);
  expect(second.pendingAction).toBeNull();
  const reopening = await service.readSession(ACCOUNT_ID, second.sessionId);
  expect(reopening.pendingAction).toMatchObject({ type: "open-channel", fundingAmount: (101n * SHANNONS_PER_CKB).toString() });
  expect(walletBalanceInCkb()).toBe(1000n - 2n);
  service.dispose();
});

test("stopping keeps paid time and refuses further extensions", async () => {
  const { service, startSession, settleSession } = createServiceHarness();
  const paid = await settleSession(await startSession("tap-to-extend", 1));
  const stopped = await service.stopSession(ACCOUNT_ID, paid.sessionId);
  const extendedAfterStop = await service.extendSession(ACCOUNT_ID, paid.sessionId);
  expect(stopped.stopped).toBe(true);
  expect(extendedAfterStop.paidUntilEpochMs).toBe(paid.paidUntilEpochMs);
  expect(extendedAfterStop.pendingAction).toBeNull();
  service.dispose();
});

test("continuous sessions raise the next invoice shortly before paid time runs out", async () => {
  const { service, startSession, settleSession } = createServiceHarness();
  const paid = await settleSession(await startSession("continuous", 1));
  await expect
    .poll(async () => (await service.readSession(ACCOUNT_ID, paid.sessionId)).pendingAction?.type, { timeout: 2000 })
    .toBe("pay-invoice");
  service.dispose();
});

test("a stopped continuous session raises no further invoices", async () => {
  const { service, startSession, settleSession } = createServiceHarness();
  const paid = await settleSession(await startSession("continuous", 1));
  await service.stopSession(ACCOUNT_ID, paid.sessionId);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect((await service.readSession(ACCOUNT_ID, paid.sessionId)).pendingAction).toBeNull();
  service.dispose();
});

test("fails the session when the wallet never opens the channel", async () => {
  const { service, startSession } = createServiceHarness({ channelOpenTimeoutMs: 20 });
  const started = await startSession("fixed-time", 1);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const timedOut = await service.readSession(ACCOUNT_ID, started.sessionId);
  expect(timedOut.failureMessage).toMatch(/did not open the channel/);
  expect(timedOut.phase).toBe("idle");
  service.dispose();
});

test("hides sessions from other accounts", async () => {
  const { service, startSession } = createServiceHarness();
  const started = await startSession("fixed-time", 1);
  await expect(service.readSession("another-account", started.sessionId)).rejects.toBeInstanceOf(SessionNotFoundError);
  service.dispose();
});

test("rejects invalid requests before touching the merchant node", async () => {
  const { service } = createServiceHarness();
  const valid = { walletNodePublicKey: SIMULATED_WALLET_NODE_PUBLIC_KEY, mode: "fixed-time", requestedMinutes: 1, assetId: "ckb" } as const;
  for (const invalid of [
    { ...valid, assetId: "doge" },
    { ...valid, mode: "turbo" as never },
    { ...valid, requestedMinutes: 0 },
    { ...valid, walletNodePublicKey: "" },
    { ...valid, walletNodePublicKey: "03aa" },
  ]) {
    await expect(service.startSession(ACCOUNT_ID, invalid)).rejects.toBeInstanceOf(InvalidChargingRequestError);
  }
  service.dispose();
});
