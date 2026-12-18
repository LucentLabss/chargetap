/**
 * Tests SQLite session and username persistence, timer restoration, CORS methods, /health merchant checks, payment receipts, and early-stop idle channel close.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, mock, test } from "node:test";
import { ChargeTapDatabase } from "../../src/db.ts";
import { CKB_ASSET } from "../../src/fiber/channel/assets.ts";
import { createChargingService } from "../../src/fiber/charging/chargingService.ts";
import { InvalidChargingRequestError } from "../../src/fiber/charging/errors.ts";
import { createSqliteSessionStore } from "../../src/fiber/charging/sqliteSessionStore.ts";
import { createSqliteUsernameDirectory } from "../../src/fiber/charging/sqliteUsernameDirectory.ts";
import { ACCOUNT_ID_HEADER, createChargingApi } from "../../src/fiber/http/chargingApi.ts";
import { createHttpServer } from "../../src/http.ts";
import {
  ACCOUNT_ID,
  SHANNONS_PER_CKB,
  STARTING_WALLET_BALANCE_IN_CKB,
} from "../support/chargingServiceHarness.ts";
import { createFakeFiberNetwork, FAKE_WALLET_NODE_PUBLIC_KEY } from "../support/fakeFiberNetwork.ts";
import { waitUntil } from "../support/waitUntil.ts";

afterEach(() => {
  mock.timers.reset();
});

test("SQLite session store persists state and restoreTimers reschedules renewal and idle close after restart", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 0, 1) });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "chargetap-sqlite-session-"));
  const dbPath = path.join(tempDir, "chargetap.db");
  const network = createFakeFiberNetwork({
    [CKB_ASSET.id]: STARTING_WALLET_BALANCE_IN_CKB * SHANNONS_PER_CKB,
  });

  try {
    // Boot #1: claim usernames, start continuous friend session, settle minute 1
    let db = new ChargeTapDatabase(dbPath);
    let usernames = createSqliteUsernameDirectory(db.getConnection());
    usernames.claim(ACCOUNT_ID, "alex");
    usernames.claim("friend-acc", "sam");

    let service = createChargingService({
      merchantGateway: network.merchantGateway,
      sessionStore: createSqliteSessionStore(db.getConnection()),
      usernameDirectory: usernames,
      timing: { idleChannelCloseDelayMs: 30_000, renewalLeadMs: 15_000 },
      onBackgroundFailure: (failure) => {
        throw failure;
      },
    });

    let view = await service.startSession(ACCOUNT_ID, {
      walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
      mode: "continuous",
      requestedMinutes: 1,
      assetId: CKB_ASSET.id,
      beneficiaryUsername: "sam",
    });

    while (view.pendingAction) {
      if (view.pendingAction.type === "open-channel") {
        await network.walletGateway.openChannel({
          merchant: view.pendingAction.merchant,
          asset: CKB_ASSET,
          fundingAmount: BigInt(view.pendingAction.fundingAmount),
        });
      } else {
        await network.walletGateway.payInvoice(view.pendingAction.invoiceAddress, {
          timeoutMs: 1000,
        });
      }
      view = await service.readSession(ACCOUNT_ID, view.sessionId);
    }

    assert.equal(view.payments.length, 1);
    assert.equal(view.payments[0]?.minutes, 1);
    assert.equal(view.payments[0]?.amount, SHANNONS_PER_CKB.toString());
    assert.ok(view.payments[0]?.paymentHash.startsWith("0x"));

    // Simulate process restart: dispose timers & close DB
    service.dispose();
    db.close();

    // Boot #2: reopen SQLite file and restore timers
    db = new ChargeTapDatabase(dbPath);
    usernames = createSqliteUsernameDirectory(db.getConnection());
    service = createChargingService({
      merchantGateway: network.merchantGateway,
      sessionStore: createSqliteSessionStore(db.getConnection()),
      usernameDirectory: usernames,
      timing: { idleChannelCloseDelayMs: 30_000, renewalLeadMs: 15_000 },
      onBackgroundFailure: (failure) => {
        throw failure;
      },
    });
    await service.restoreTimers();

    const restored = await service.readSession(ACCOUNT_ID, view.sessionId);
    assert.equal(restored.beneficiaryUsername, "sam");
    assert.equal(restored.totalCharged, SHANNONS_PER_CKB.toString());
    assert.equal(restored.payments.length, 1);

    // Restored renewal timer triggers 15s before expiry
    mock.timers.tick(45_000);
    await waitUntil(
      async () =>
        (await service.readSession(ACCOUNT_ID, view.sessionId)).pendingAction?.type ===
        "pay-invoice",
    );

    // Stop before renewal is paid, then advance past expiry + idle close delay -> channel closes and refunds
    await service.stopSession(ACCOUNT_ID, view.sessionId);
    mock.timers.tick(15_000);
    for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r));
    mock.timers.tick(30_000);
    await waitUntil(
      () =>
        network.readWalletBalance(CKB_ASSET.id) ===
        (STARTING_WALLET_BALANCE_IN_CKB - 1n) * SHANNONS_PER_CKB,
    );

    service.dispose();
    db.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("SQLite username directory migrates legacy usernames.json and enforces uniqueness", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "chargetap-sqlite-users-"));
  const dbPath = path.join(tempDir, "chargetap.db");
  const legacyPath = path.join(tempDir, "usernames.json");
  fs.writeFileSync(legacyPath, JSON.stringify({ alice: "acc-alice" }));

  try {
    let db = new ChargeTapDatabase(dbPath);
    let dir = createSqliteUsernameDirectory(db.getConnection(), {
      legacyFilePath: legacyPath,
    });
    assert.equal(dir.findAccountId("alice"), "acc-alice");
    assert.equal(dir.findUsername("acc-alice"), "alice");

    assert.throws(
      () => dir.claim("acc-bob", "alice"),
      InvalidChargingRequestError,
    );
    dir.claim("acc-bob", "bob");
    db.close();

    // Reopen without legacy file -> persisted in SQLite
    fs.unlinkSync(legacyPath);
    db = new ChargeTapDatabase(dbPath);
    dir = createSqliteUsernameDirectory(db.getConnection(), {
      legacyFilePath: legacyPath,
    });
    assert.equal(dir.findAccountId("alice"), "acc-alice");
    assert.equal(dir.findAccountId("bob"), "acc-bob");
    dir.release("acc-bob");
    assert.equal(dir.findUsername("acc-bob"), undefined);
    db.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("OPTIONS preflight allows PUT/DELETE and /health reflects merchant node reachability", async () => {
  const network = createFakeFiberNetwork({
    [CKB_ASSET.id]: STARTING_WALLET_BALANCE_IN_CKB * SHANNONS_PER_CKB,
  });
  let merchantReachable = true;
  const service = createChargingService({
    merchantGateway: {
      ...network.merchantGateway,
      async readIdentity() {
        if (!merchantReachable) throw new Error("Merchant RPC unreachable");
        return network.merchantGateway.readIdentity();
      },
    },
    sessionStore: createSqliteSessionStore(new ChargeTapDatabase(":memory:").getConnection()),
  });

  const server = createHttpServer({} as never, { corsOrigin: "*" }, createChargingApi(service));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const preflight = await fetch(`${baseUrl}/api/charging/username`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    const allowedMethods = preflight.headers.get("access-control-allow-methods") ?? "";
    assert.match(allowedMethods, /\bPUT\b/);
    assert.match(allowedMethods, /\bDELETE\b/);

    const okHealth = await fetch(`${baseUrl}/health`);
    assert.equal(okHealth.status, 200);
    const okBody = (await okHealth.json()) as {
      ok: boolean;
      charging: { enabled: boolean; reachable: boolean; publicKey?: string };
    };
    assert.equal(okBody.ok, true);
    assert.equal(okBody.charging.enabled, true);
    assert.equal(okBody.charging.reachable, true);
    assert.ok(okBody.charging.publicKey);

    merchantReachable = false;
    const downHealth = await fetch(`${baseUrl}/health`);
    assert.equal(downHealth.status, 503);
    const downBody = (await downHealth.json()) as {
      ok: boolean;
      charging: { enabled: boolean; reachable: boolean; error?: string };
    };
    assert.equal(downBody.ok, false);
    assert.equal(downBody.charging.reachable, false);
    assert.match(downBody.charging.error ?? "", /unreachable/);
  } finally {
    service.dispose();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("stop during first invoice settles receipt without extending time and closes idle channel", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 0, 1) });
  const network = createFakeFiberNetwork({
    [CKB_ASSET.id]: STARTING_WALLET_BALANCE_IN_CKB * SHANNONS_PER_CKB,
  });
  const db = new ChargeTapDatabase(":memory:");
  const service = createChargingService({
    merchantGateway: network.merchantGateway,
    sessionStore: createSqliteSessionStore(db.getConnection()),
    timing: { idleChannelCloseDelayMs: 30_000 },
    onBackgroundFailure: (failure) => {
      throw failure;
    },
  });

  try {
    const opened = await service.startSession(ACCOUNT_ID, {
      walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
      mode: "tap-to-extend",
      requestedMinutes: 1,
      assetId: CKB_ASSET.id,
    });
    assert.equal(opened.pendingAction?.type, "open-channel");
    await network.walletGateway.openChannel({
      merchant: opened.pendingAction.merchant,
      asset: CKB_ASSET,
      fundingAmount: BigInt(opened.pendingAction.fundingAmount),
    });

    const invoiced = await service.readSession(ACCOUNT_ID, opened.sessionId);
    assert.equal(invoiced.pendingAction?.type, "pay-invoice");

    // Stop while invoice is in flight, then wallet pays invoice
    await service.stopSession(ACCOUNT_ID, opened.sessionId);
    await network.walletGateway.payInvoice(invoiced.pendingAction.invoiceAddress, {
      timeoutMs: 1000,
    });
    const afterSettle = await service.readSession(ACCOUNT_ID, opened.sessionId);
    assert.equal(afterSettle.paidUntilEpochMs, null);
    assert.equal(afterSettle.payments.length, 1);
    assert.equal(afterSettle.payments[0]?.settledAfterStop, true);

    // Idle channel close still triggers and refunds remaining balance + reserve
    mock.timers.tick(30_000);
    await waitUntil(
      () =>
        network.readWalletBalance(CKB_ASSET.id) ===
        (STARTING_WALLET_BALANCE_IN_CKB - 1n) * SHANNONS_PER_CKB,
    );
  } finally {
    service.dispose();
    db.close();
  }
});

test("early stop right after opening channel triggers idle channel close without any invoice paid", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 0, 1) });
  const network = createFakeFiberNetwork({
    [CKB_ASSET.id]: STARTING_WALLET_BALANCE_IN_CKB * SHANNONS_PER_CKB,
  });
  const db = new ChargeTapDatabase(":memory:");
  const service = createChargingService({
    merchantGateway: network.merchantGateway,
    sessionStore: createSqliteSessionStore(db.getConnection()),
    timing: { idleChannelCloseDelayMs: 30_000 },
    onBackgroundFailure: (failure) => {
      throw failure;
    },
  });

  try {
    const opened = await service.startSession(ACCOUNT_ID, {
      walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
      mode: "tap-to-extend",
      requestedMinutes: 1,
      assetId: CKB_ASSET.id,
    });
    assert.equal(opened.pendingAction?.type, "open-channel");
    await network.walletGateway.openChannel({
      merchant: opened.pendingAction.merchant,
      asset: CKB_ASSET,
      fundingAmount: BigInt(opened.pendingAction.fundingAmount),
    });

    await service.readSession(ACCOUNT_ID, opened.sessionId);
    await service.stopSession(ACCOUNT_ID, opened.sessionId);

    mock.timers.tick(30_000);
    await waitUntil(
      () =>
        network.readWalletBalance(CKB_ASSET.id) ===
        STARTING_WALLET_BALANCE_IN_CKB * SHANNONS_PER_CKB,
    );
  } finally {
    service.dispose();
    db.close();
  }
});

test("ACCOUNT_ID_HEADER constant remains stable", () => {
  assert.equal(ACCOUNT_ID_HEADER, "x-chargetap-account-id");
});
