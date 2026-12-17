/**
 * Automated test suite verifying ChargeTap session invariants, payment safety, repo charging modes, and LiveFiberAdapter RPC calls.
 */
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import type { AppConfig } from "../src/config.ts";
import { ChargeTapDatabase } from "../src/db.ts";
import { LiveFiberAdapter } from "../src/fiber/live.ts";
import { MockFiberAdapter } from "../src/fiber/mock.ts";
import { UncertainSendError } from "../src/fiber/types.ts";
import { createHttpServer } from "../src/http.ts";
import { SimulatedPortController } from "../src/port/controller.ts";
import { ChargeTapService } from "../src/service.ts";
import type { PortDto, SessionDto } from "../src/types.ts";

function makeTestConfig(): AppConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    corsOrigin: "*",
    dbPath: ":memory:",
    fiberMode: "mock",
    fiberCurrency: "Fibt",
    payerRpcUrl: "http://127.0.0.1:8227",
    payerRpcToken: "",
    ports: [
      {
        id: "booth-a",
        boothId: "booth-a",
        boothLabel: "Booth A · Main Campus",
        portLabel: "Port 1",
        pricePerMinuteShannons: 100_000_000n,
        maxFeeShannons: 1_000_000n,
        rpcUrl: "http://127.0.0.1:8228",
        simulated: true,
        enabled: true,
      },
      {
        id: "booth-b",
        boothId: "booth-b",
        boothLabel: "Booth B · Bus Terminal",
        portLabel: "Port 1",
        pricePerMinuteShannons: 150_000_000n,
        maxFeeShannons: 1_000_000n,
        rpcUrl: "http://127.0.0.1:8229",
        simulated: true,
        enabled: true,
      },
    ],
    maxFeeShannons: 1_000_000n,
    minuteDurationMs: 60_000,
    renewalLeadMs: 15_000,
    workerIntervalMs: 1_000,
    invoiceExpirySeconds: 120,
    portSimulated: true,
    boostDurationMs: 120_000,
    mockSettleDelayMs: 1_500,
    mockFeeShannons: 10_000n,
  };
}

async function createTestHarness(initialTimeMs = Date.parse("2026-12-17T12:00:00.000Z")) {
  let clockMs = initialTimeMs;
  const now = () => clockMs;
  const advanceBy = (ms: number) => {
    clockMs += ms;
  };

  const config = makeTestConfig();
  const db = new ChargeTapDatabase(":memory:");
  db.seedPorts(config.ports);

  const fiber = new MockFiberAdapter({
    settleDelayMs: config.mockSettleDelayMs,
    feeShannons: config.mockFeeShannons,
    boothIds: ["booth-a", "booth-b"],
    now,
  });
  const portController = new SimulatedPortController();
  const service = new ChargeTapService({
    db,
    fiber,
    portController,
    config,
    now,
  });

  const server = createHttpServer(service, config);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function api<T>(
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  async function cleanup(): Promise<void> {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await service.stopWorker();
    db.close();
  }

  return {
    now,
    advanceBy,
    config,
    db,
    fiber,
    portController,
    service,
    api,
    cleanup,
  };
}

test("ports listing, lookup, and availability toggle", async () => {
  const h = await createTestHarness();
  try {
    const listRes = await h.api<{ ports: PortDto[] }>("/api/ports");
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.ports.length, 2);
    assert.equal(listRes.data.ports[0]?.id, "booth-a");
    assert.equal(listRes.data.ports[0]?.available, true);
    assert.equal(listRes.data.ports[0]?.pricePerMinuteShannons, "100000000");

    const singleRes = await h.api<PortDto>("/api/ports/booth-b");
    assert.equal(singleRes.status, 200);
    assert.equal(singleRes.data.pricePerMinuteShannons, "150000000");

    const startRes = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "300000000",
        startKey: "key-avail-1",
      }),
    });
    assert.equal(startRes.status, 201);

    const busyPort = await h.api<PortDto>("/api/ports/booth-a");
    assert.equal(busyPort.data.available, false);
    assert.equal(busyPort.data.activeSessionId, startRes.data.id);

    await h.api(`/api/sessions/${startRes.data.id}/stop`, { method: "POST" });
    const freedPort = await h.api<PortDto>("/api/ports/booth-a");
    assert.equal(freedPort.data.available, true);
  } finally {
    await h.cleanup();
  }
});

test("core demo flow: Booth A minute 1 + renewal, Stop, then Booth B from same balance", async () => {
  const h = await createTestHarness();
  try {
    const initialPayerBalance = h.fiber.getPayerBalance();

    // Start Booth A continuous session
    const startA = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "305000000",
        startKey: "demo-booth-a",
        mode: "continuous",
      }),
    });
    assert.equal(startA.status, 201);
    assert.equal(startA.data.status, "paying");
    assert.equal(startA.data.paidUntil, null);

    // Tick creates invoice and sends payment (in_flight)
    await h.service.tick();
    let sessionA = (await h.api<SessionDto>(`/api/sessions/${startA.data.id}`)).data;
    assert.equal(sessionA.status, "paying");
    assert.equal(sessionA.renewalPending, true);
    assert.equal(sessionA.payments.length, 1);
    assert.equal(sessionA.payments[0]?.state, "in_flight");

    // Advance past mock settle delay (1500ms) -> confirms minute 1
    h.advanceBy(1_500);
    await h.service.tick();
    sessionA = (await h.api<SessionDto>(`/api/sessions/${startA.data.id}`)).data;
    assert.equal(sessionA.status, "charging");
    assert.equal(sessionA.portOn, true);
    assert.equal(sessionA.renewalPending, false);
    assert.equal(sessionA.totalSpentShannons, "100010000");
    assert.equal(sessionA.payments[0]?.state, "confirmed");
    assert.equal(sessionA.payments[0]?.payerStatus, "Success");
    assert.equal(sessionA.payments[0]?.boothStatus, "Paid");
    assert.match(sessionA.payments[0]?.paymentHash ?? "", /^0x[0-9a-f]{64}$/);
    const firstPaidUntilMs = Date.parse(sessionA.paidUntil!);
    assert.equal(firstPaidUntilMs, h.now() + 60_000);

    // Advance into renewal window (46s elapsed -> 14s remaining <= 15s lead)
    h.advanceBy(46_000);
    await h.service.tick();
    sessionA = (await h.api<SessionDto>(`/api/sessions/${startA.data.id}`)).data;
    assert.equal(sessionA.payments.length, 2);
    assert.equal(sessionA.payments[1]?.kind, "renewal");
    assert.equal(sessionA.payments[1]?.state, "in_flight");
    assert.equal(sessionA.renewalPending, true);

    // Advance 1.5s -> renewal settles and extends paidUntil by 60s
    h.advanceBy(1_500);
    await h.service.tick();
    sessionA = (await h.api<SessionDto>(`/api/sessions/${startA.data.id}`)).data;
    assert.equal(sessionA.payments[1]?.state, "confirmed");
    assert.equal(sessionA.totalSpentShannons, "200020000");
    assert.equal(Date.parse(sessionA.paidUntil!), firstPaidUntilMs + 60_000);

    // Stop Booth A and advance past paidUntil
    const stoppedA = await h.api<SessionDto>(`/api/sessions/${startA.data.id}/stop`, {
      method: "POST",
    });
    assert.equal(stoppedA.data.status, "stopping");
    assert.equal(stoppedA.data.stopped, true);
    h.advanceBy(120_000);
    await h.service.tick();
    sessionA = (await h.api<SessionDto>(`/api/sessions/${startA.data.id}`)).data;
    assert.equal(sessionA.status, "ended");
    assert.equal(sessionA.portOn, false);
    assert.equal(sessionA.payments.length, 2);

    // Now pay Booth B from the SAME payer balance
    const startB = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-b",
        spendingLimitShannons: "200000000",
        startKey: "demo-booth-b",
        mode: "fixed-time",
        initialMinutes: 1,
      }),
    });
    assert.equal(startB.status, 201);
    await h.service.tick();
    h.advanceBy(1_500);
    await h.service.tick();

    const sessionB = (await h.api<SessionDto>(`/api/sessions/${startB.data.id}`)).data;
    assert.equal(sessionB.status, "charging");
    assert.equal(sessionB.portOn, true);
    assert.equal(sessionB.totalSpentShannons, "150010000");
    assert.equal(sessionB.payments[0]?.state, "confirmed");
    assert.equal(sessionB.payments[0]?.boothStatus, "Paid");

    assert.equal(h.fiber.getBoothReceived("booth-a"), 200_000_000n);
    assert.equal(h.fiber.getBoothReceived("booth-b"), 150_000_000n);
    assert.equal(
      h.fiber.getPayerBalance(),
      initialPayerBalance - 200_020_000n - 150_010_000n,
    );
  } finally {
    await h.cleanup();
  }
});

test("startKey idempotency and busy-port rejection", async () => {
  const h = await createTestHarness();
  try {
    const first = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "200000000",
        startKey: "idem-key-1",
      }),
    });
    assert.equal(first.status, 201);

    await h.service.tick();
    h.advanceBy(1_500);
    await h.service.tick();

    // Retry with same startKey returns 200 and same session without extra payment
    const retry = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "200000000",
        startKey: "idem-key-1",
      }),
    });
    assert.equal(retry.status, 200);
    assert.equal(retry.data.id, first.data.id);
    assert.equal(retry.data.payments.length, 1);

    // Same startKey on different port -> 409 START_KEY_CONFLICT
    const keyConflict = await h.api<{ error: { code: string } }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-b",
        spendingLimitShannons: "200000000",
        startKey: "idem-key-1",
      }),
    });
    assert.equal(keyConflict.status, 409);
    assert.equal(keyConflict.data.error.code, "START_KEY_CONFLICT");

    // Different startKey on busy booth-a -> 409 PORT_BUSY
    const busy = await h.api<{ error: { code: string } }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "200000000",
        startKey: "different-key-2",
      }),
    });
    assert.equal(busy.status, 409);
    assert.equal(busy.data.error.code, "PORT_BUSY");
  } finally {
    await h.cleanup();
  }
});

test("spending limit enforces rate + maxFee headroom", async () => {
  const h = await createTestHarness();
  try {
    // Reject if initial limit cannot cover 100M + 1M maxFee
    const tooLow = await h.api<{ error: { code: string } }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "100500000",
        startKey: "cap-too-low",
      }),
    });
    assert.equal(tooLow.status, 400);
    assert.equal(tooLow.data.error.code, "SPENDING_LIMIT_TOO_LOW");

    // Limit allows 1 minute (100M + 10k fee = 100.01M spent), but NOT 2nd minute + 1M maxFee (201.01M > 200M)
    const start = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "200000000",
        startKey: "cap-one-min",
        mode: "continuous",
      }),
    });
    assert.equal(start.status, 201);

    await h.service.tick();
    h.advanceBy(1_500);
    await h.service.tick();

    // Enter renewal window; should NOT buy minute 2 due to fee headroom check
    h.advanceBy(50_000);
    await h.service.tick();
    let session = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    assert.equal(session.payments.length, 1);
    assert.equal(session.endReason, "spending_limit_reached");
    assert.equal(session.status, "charging");
    assert.equal(session.portOn, true);

    // Advance past paidUntil -> ended
    h.advanceBy(15_000);
    await h.service.tick();
    session = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    assert.equal(session.status, "ended");
    assert.equal(session.portOn, false);
    assert.equal(session.endReason, "spending_limit_reached");
  } finally {
    await h.cleanup();
  }
});

test("Stop logs in-flight settlement without extending paidUntil or re-enabling port", async () => {
  const h = await createTestHarness();
  try {
    const start = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "500000000",
        startKey: "stop-inflight",
        mode: "continuous",
      }),
    });
    assert.equal(start.status, 201);

    // Confirm minute 1
    await h.service.tick();
    h.advanceBy(1_500);
    await h.service.tick();
    const afterMin1 = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    const paidUntilBeforeStop = afterMin1.paidUntil;

    // Trigger renewal (now in_flight)
    h.advanceBy(46_000);
    await h.service.tick();
    const inflight = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    assert.equal(inflight.payments[1]?.state, "in_flight");

    // Stop while renewal is in_flight, and advance past paidUntil
    await h.api(`/api/sessions/${start.data.id}/stop`, { method: "POST" });
    h.advanceBy(20_000);
    await h.service.tick();

    const finalSession = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    assert.equal(finalSession.status, "ended");
    assert.equal(finalSession.portOn, false);
    assert.equal(finalSession.paidUntil, paidUntilBeforeStop);
    assert.equal(finalSession.totalSpentShannons, "200020000");
    assert.equal(finalSession.payments[1]?.state, "settled_after_stop");
  } finally {
    await h.cleanup();
  }
});

test("failed initial payment and stalled renewal at expiry grant zero extra time", async () => {
  const h = await createTestHarness();
  try {
    // 1. Failed initial payment
    h.fiber.failNextSend("No route found");
    const failedStart = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "300000000",
        startKey: "fail-initial",
      }),
    });
    assert.equal(failedStart.status, 201);
    await h.service.tick();

    const failedSession = (await h.api<SessionDto>(`/api/sessions/${failedStart.data.id}`)).data;
    assert.equal(failedSession.status, "failed");
    assert.equal(failedSession.paidUntil, null);
    assert.equal(failedSession.portOn, false);
    assert.match(failedSession.paymentError ?? "", /No route found/);

    // Port must be free again after failure
    const portA = await h.api<PortDto>("/api/ports/booth-a");
    assert.equal(portA.data.available, true);

    // 2. Stalled renewal at expiry switches port off
    const s2 = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "300000000",
        startKey: "stall-renewal",
        mode: "continuous",
      }),
    });
    await h.service.tick();
    h.advanceBy(1_500);
    await h.service.tick();

    const beforeExpiry = (await h.api<SessionDto>(`/api/sessions/${s2.data.id}`)).data;
    const paidUntil = beforeExpiry.paidUntil;

    h.fiber.stallNextPayment();
    h.advanceBy(46_000);
    await h.service.tick();
    // Advance past paidUntil while renewal is still Inflight
    h.advanceBy(20_000);
    await h.service.tick();

    const expired = (await h.api<SessionDto>(`/api/sessions/${s2.data.id}`)).data;
    assert.equal(expired.status, "ended");
    assert.equal(expired.portOn, false);
    assert.equal(expired.paidUntil, paidUntil);
    assert.equal(expired.endReason, "expired_while_payment_pending");
    assert.equal(expired.payments[1]?.state, "in_flight");
  } finally {
    await h.cleanup();
  }
});

test("dual verification waits for booth Paid and applies confirmed hash once", async () => {
  const h = await createTestHarness();
  try {
    h.fiber.delayNextBoothPaid(2_000);
    const start = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "200000000",
        startKey: "dual-verify",
        mode: "fixed-time",
      }),
    });
    await h.service.tick();

    // At +1500ms payer is Success, booth is still Received
    h.advanceBy(1_500);
    await h.service.tick();
    let session = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    assert.equal(session.status, "paying");
    assert.equal(session.paidUntil, null);
    assert.equal(session.payments[0]?.payerStatus, "Success");
    assert.equal(session.payments[0]?.boothStatus, "Received");
    assert.equal(session.payments[0]?.state, "in_flight");

    // At +2000ms more, booth is Paid -> confirmed once
    h.advanceBy(2_000);
    await h.service.tick();
    session = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    assert.equal(session.status, "charging");
    assert.equal(session.payments[0]?.state, "confirmed");
    assert.equal(session.payments[0]?.boothStatus, "Paid");
    const confirmedPaidUntil = session.paidUntil;

    // Extra ticks never re-credit the same hash
    await h.service.tick();
    await h.service.tick();
    const afterExtraTicks = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    assert.equal(afterExtraTicks.paidUntil, confirmedPaidUntil);
    assert.equal(afterExtraTicks.totalSpentShannons, "100010000");
  } finally {
    await h.cleanup();
  }
});

test("uncertain send_payment error keeps tracking original payment_hash without duplicate invoice", async () => {
  const h = await createTestHarness();
  try {
    h.fiber.uncertainSendOnce();
    const start = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "200000000",
        startKey: "uncertain-send-1",
      }),
    });

    await h.service.tick();
    let session = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    assert.equal(session.payments.length, 1);
    assert.equal(session.payments[0]?.state, "in_flight");
    const originalHash = session.payments[0]?.paymentHash;

    // Next tick reconciles by originalHash without creating a second payment
    h.advanceBy(1_500);
    await h.service.tick();
    session = (await h.api<SessionDto>(`/api/sessions/${start.data.id}`)).data;
    assert.equal(session.payments.length, 1);
    assert.equal(session.payments[0]?.paymentHash, originalHash);
    assert.equal(session.payments[0]?.state, "confirmed");
    assert.equal(session.status, "charging");
  } finally {
    await h.cleanup();
  }
});

test("fixed-time and tap-to-extend modes match ChargingPort contract", async () => {
  const h = await createTestHarness();
  try {
    // 1. fixed-time 3 min: pays upfront, never auto-renews
    const fixed = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "350000000",
        startKey: "fixed-3m",
        mode: "fixed-time",
        initialMinutes: 3,
      }),
    });
    assert.equal(fixed.status, 201);
    await h.service.tick();
    h.advanceBy(1_500);
    await h.service.tick();

    let fixedDto = (await h.api<SessionDto>(`/api/sessions/${fixed.data.id}`)).data;
    assert.equal(fixedDto.status, "charging");
    assert.equal(Date.parse(fixedDto.paidUntil!), h.now() + 180_000);

    // Near expiry: no renewal
    h.advanceBy(170_000);
    await h.service.tick();
    fixedDto = (await h.api<SessionDto>(`/api/sessions/${fixed.data.id}`)).data;
    assert.equal(fixedDto.payments.length, 1);

    // Manual extend rejected on fixed-time
    const badExtend = await h.api<{ error: { code: string } }>(
      `/api/sessions/${fixed.data.id}/extend`,
      {
        method: "POST",
        body: JSON.stringify({ extendKey: "bad-ext", minutes: 1 }),
      },
    );
    assert.equal(badExtend.status, 400);
    assert.equal(badExtend.data.error.code, "MODE_NOT_EXTENDABLE");

    // 2. tap-to-extend on booth-b
    const tap = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-b",
        spendingLimitShannons: "400000000",
        startKey: "tap-1",
        mode: "tap-to-extend",
        initialMinutes: 1,
      }),
    });
    await h.service.tick();
    h.advanceBy(1_500);
    await h.service.tick();
    const initialTap = (await h.api<SessionDto>(`/api/sessions/${tap.data.id}`)).data;
    const baseUntil = Date.parse(initialTap.paidUntil!);

    // Trigger +1 min extension
    const extRes = await h.api<SessionDto>(`/api/sessions/${tap.data.id}/extend`, {
      method: "POST",
      body: JSON.stringify({ extendKey: "ext-1", minutes: 1 }),
    });
    assert.equal(extRes.status, 200);
    assert.equal(extRes.data.renewalPending, true);
    assert.equal(extRes.data.payments.length, 2);

    // Idempotent retry with same extendKey returns 200 without adding a 3rd payment
    const extRetry = await h.api<SessionDto>(`/api/sessions/${tap.data.id}/extend`, {
      method: "POST",
      body: JSON.stringify({ extendKey: "ext-1", minutes: 1 }),
    });
    assert.equal(extRetry.status, 200);
    assert.equal(extRetry.data.payments.length, 2);

    // Different extendKey while in_flight -> 409 PAYMENT_IN_FLIGHT
    const extInFlight = await h.api<{ error: { code: string } }>(
      `/api/sessions/${tap.data.id}/extend`,
      {
        method: "POST",
        body: JSON.stringify({ extendKey: "ext-2", minutes: 1 }),
      },
    );
    assert.equal(extInFlight.status, 409);
    assert.equal(extInFlight.data.error.code, "PAYMENT_IN_FLIGHT");

    h.advanceBy(1_500);
    await h.service.tick();
    const afterExt = (await h.api<SessionDto>(`/api/sessions/${tap.data.id}`)).data;
    assert.equal(afterExt.renewalPending, false);
    assert.equal(afterExt.payments[1]?.state, "confirmed");
    assert.equal(Date.parse(afterExt.paidUntil!), baseUntil + 60_000);
  } finally {
    await h.cleanup();
  }
});

test("free boost is separate from billing and rejected when port is busy", async () => {
  const h = await createTestHarness();
  try {
    const boostRes = await h.api<{ id: string; active: boolean; portId: string }>(
      "/api/ports/booth-a/boost",
      {
        method: "POST",
        body: JSON.stringify({ operatorNote: "Phone battery at 0%" }),
      },
    );
    assert.equal(boostRes.status, 201);
    assert.equal(boostRes.data.active, true);
    assert.equal(boostRes.data.portId, "booth-a");

    const portWithBoost = await h.api<PortDto>("/api/ports/booth-a");
    assert.ok(portWithBoost.data.activeBoost);
    assert.equal(portWithBoost.data.activeBoost.active, true);

    // Starting a paid session on booth-a is still allowed, and afterwards boost is blocked
    const start = await h.api<SessionDto>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        portId: "booth-a",
        spendingLimitShannons: "200000000",
        startKey: "after-boost",
      }),
    });
    assert.equal(start.status, 201);

    const busyBoost = await h.api<{ error: { code: string } }>("/api/ports/booth-a/boost", {
      method: "POST",
      body: JSON.stringify({}),
    });
    assert.equal(busyBoost.status, 409);
    assert.equal(busyBoost.data.error.code, "PORT_BUSY");
  } finally {
    await h.cleanup();
  }
});

test("LiveFiberAdapter speaks JSON-RPC 2.0 hex quantities and maps uncertain sends", async () => {
  const rpcCalls: Array<{ node: string; method: string; params: unknown[] }> = [];
  let failNextSendWith502 = false;
  const fixedHash = `0x${"ab".repeat(32)}`;

  function makeRpcServer(node: string): http.Server {
    return http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        id: number;
        method: string;
        params: unknown[];
      };
      rpcCalls.push({ node, method: body.method, params: body.params });

      if (body.method === "send_payment" && failNextSendWith502) {
        failNextSendWith502 = false;
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Bad gateway" }));
        return;
      }

      let result: unknown;
      switch (body.method) {
        case "node_info":
          result = { version: "0.6.0" };
          break;
        case "new_invoice":
          result = {
            invoice_address: "fibt1live_test_invoice",
            invoice: { data: { payment_hash: fixedHash } },
          };
          break;
        case "send_payment":
          result = {
            payment_hash: fixedHash,
            status: "Inflight",
            fee: "0x2710",
          };
          break;
        case "get_payment":
          result = {
            payment_hash: fixedHash,
            status: "Success",
            fee: "0x2710",
          };
          break;
        case "get_invoice":
          result = {
            invoice: { data: { payment_hash: fixedHash } },
            status: "Paid",
          };
          break;
        default:
          res.writeHead(400);
          res.end();
          return;
      }

      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
    });
  }

  const payerSrv = makeRpcServer("payer");
  const boothSrv = makeRpcServer("booth-a");
  await new Promise<void>((r) => payerSrv.listen(0, "127.0.0.1", () => r()));
  await new Promise<void>((r) => boothSrv.listen(0, "127.0.0.1", () => r()));

  try {
    const payerAddr = payerSrv.address();
    const boothAddr = boothSrv.address();
    assert(payerAddr && typeof payerAddr === "object");
    assert(boothAddr && typeof boothAddr === "object");

    const adapter = new LiveFiberAdapter({
      currency: "Fibt",
      payer: { rpcUrl: `http://127.0.0.1:${payerAddr.port}` },
      booths: {
        "booth-a": { rpcUrl: `http://127.0.0.1:${boothAddr.port}` },
      },
    });

    const health = await adapter.healthCheck();
    assert.deepEqual(health, [
      { node: "payer", reachable: true },
      { node: "booth-a", reachable: true },
    ]);

    const inv = await adapter.newInvoice({
      boothId: "booth-a",
      amountShannons: 100_000_000n,
      description: "ChargeTap test",
      expirySeconds: 120,
    });
    assert.equal(inv.invoiceAddress, "fibt1live_test_invoice");
    assert.equal(inv.paymentHash, fixedHash);

    const newInvoiceCall = rpcCalls.find((c) => c.method === "new_invoice");
    const invParam = newInvoiceCall?.params[0] as Record<string, unknown>;
    assert.equal(invParam.amount, "0x5f5e100");
    assert.equal(invParam.currency, "Fibt");
    assert.equal(invParam.expiry, "0x78");
    assert.match(String(invParam.payment_preimage), /^0x[0-9a-f]{64}$/);

    const sent = await adapter.sendPayment({
      invoiceAddress: inv.invoiceAddress,
      paymentHash: inv.paymentHash,
      maxFeeShannons: 1_000_000n,
    });
    assert.equal(sent.status, "Inflight");
    assert.equal(sent.feeShannons, 10_000n);

    const sendCall = rpcCalls.find((c) => c.method === "send_payment");
    const sendParam = sendCall?.params[0] as Record<string, unknown>;
    assert.equal(sendParam.max_fee_amount, "0xf4240");

    const payment = await adapter.getPayment({ paymentHash: inv.paymentHash });
    assert.equal(payment.status, "Success");
    assert.equal(payment.feeShannons, 10_000n);

    const invoice = await adapter.getInvoice({
      boothId: "booth-a",
      paymentHash: inv.paymentHash,
    });
    assert.equal(invoice.status, "Paid");

    failNextSendWith502 = true;
    await assert.rejects(
      () =>
        adapter.sendPayment({
          invoiceAddress: inv.invoiceAddress,
          paymentHash: inv.paymentHash,
          maxFeeShannons: 1_000_000n,
        }),
      UncertainSendError,
    );
  } finally {
    await new Promise<void>((r) => payerSrv.close(() => r()));
    await new Promise<void>((r) => boothSrv.close(() => r()));
  }
});
