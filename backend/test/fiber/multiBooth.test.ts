/**
 * Tests 3-node Router + Booth A + Booth B multi-hop charging, public booth listing, multi-node health checks, config parsing, and routing fee headroom.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, mock, test } from "node:test";
import { loadConfig } from "../../src/config.ts";
import { ChargeTapDatabase } from "../../src/db.ts";
import { CKB_ASSET } from "../../src/fiber/channel/assets.ts";
import type {
  InvoiceStatus,
  MerchantFiberGateway,
  PaymentChannel,
  WalletFiberGateway,
} from "../../src/fiber/channel/types.ts";
import { PaymentFailedError } from "../../src/fiber/channel/walletNodeGateway.ts";
import { createChargingService } from "../../src/fiber/charging/chargingService.ts";
import { createSqliteSessionStore } from "../../src/fiber/charging/sqliteSessionStore.ts";
import { createChargingApi } from "../../src/fiber/http/chargingApi.ts";
import { createHttpServer } from "../../src/http.ts";
import {
  ACCOUNT_ID,
  SHANNONS_PER_CKB,
  STARTING_WALLET_BALANCE_IN_CKB,
} from "../support/chargingServiceHarness.ts";
import { FAKE_WALLET_NODE_PUBLIC_KEY } from "../support/fakeFiberNetwork.ts";
import { waitUntil } from "../support/waitUntil.ts";

const ENV_KEYS = [
  "FIBER_MERCHANT_P2P_ADDRESS",
  "FIBER_MERCHANT_RPC_URL",
  "FIBER_BOOTH_A_RPC_URL",
  "FIBER_BOOTH_A_LABEL",
  "FIBER_BOOTH_B_RPC_URL",
  "FIBER_BOOTH_B_LABEL",
  "CHARGING_ROUTING_FEE_BUFFER_SHANNONS",
];

afterEach(() => {
  mock.timers.reset();
  for (const key of ENV_KEYS) delete process.env[key];
});

function createThreeNodeNetwork() {
  let walletBalance = STARTING_WALLET_BALANCE_IN_CKB * SHANNONS_PER_CKB;
  let openChannelCount = 0;
  let invoiceCount = 0;
  const channels: Array<{
    channelId: string;
    state: "ready" | "closed";
    spendableBalance: bigint;
    reservedBalance: bigint;
  }> = [];
  const invoices = new Map<
    string,
    { boothId: string; invoiceAddress: string; amount: bigint; status: InvoiceStatus }
  >();
  const receivedByBooth = new Map<string, bigint>();

  const routerGateway: MerchantFiberGateway = {
    async readIdentity() {
      return {
        publicKey: `03${"11".repeat(32)}`,
        peerAddress: "/ip4/127.0.0.1/tcp/8228/ws/p2p/QmRouter",
      };
    },
    async createInvoice() {
      throw new Error("Router should not issue booth invoices directly in Option B");
    },
    async readInvoiceStatus() {
      throw new Error("Router should not read booth invoices directly in Option B");
    },
    async readChannelWithPeer(peerPublicKey, asset): Promise<PaymentChannel | null> {
      const ch = [...channels].reverse().find((c) => c.state !== "closed");
      if (!ch) return null;
      return {
        channelId: ch.channelId,
        counterpartyPublicKey: peerPublicKey,
        assetId: asset.id,
        state: "ready",
        spendableBalance: ch.spendableBalance,
      };
    },
    async closeChannelCooperatively(channelId) {
      const ch = channels.find((c) => c.channelId === channelId);
      if (!ch || ch.state === "closed") return;
      ch.state = "closed";
      walletBalance += ch.spendableBalance + ch.reservedBalance;
    },
  };

  function makeBoothGateway(boothId: string, pubByte: string) {
    return {
      async readIdentity() {
        return {
          publicKey: `03${pubByte.repeat(32)}`,
          peerAddress: `/ip4/172.28.0.1/tcp/8228/p2p/Qm${boothId}`,
        };
      },
      async createInvoice({ amount }: { amount: bigint }) {
        invoiceCount += 1;
        const paymentHash = `0x${invoiceCount.toString(16).padStart(64, "0")}`;
        const invoiceAddress = `fibt-${boothId}-${paymentHash}`;
        invoices.set(paymentHash, {
          boothId,
          invoiceAddress,
          amount,
          status: "open",
        });
        return { invoiceAddress, paymentHash };
      },
      async readInvoiceStatus(paymentHash: string): Promise<InvoiceStatus> {
        const inv = invoices.get(paymentHash);
        if (!inv) throw new Error(`Unknown invoice ${paymentHash}`);
        return inv.status;
      },
    };
  }

  const walletGateway: WalletFiberGateway = {
    async readNodePublicKey() {
      return FAKE_WALLET_NODE_PUBLIC_KEY;
    },
    async readNodeProfile() {
      return {
        publicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
        fundingLockScript: {
          code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
          hash_type: "type",
          args: "0xb39bbc0b3673c7d36450bc14cfcdad2d559c6c64",
        },
      };
    },
    async connectToMerchant() {},
    async openChannel({ asset, fundingAmount }) {
      if (walletBalance < fundingAmount) throw new PaymentFailedError("insufficient funds");
      walletBalance -= fundingAmount;
      openChannelCount += 1;
      channels.push({
        channelId: `0x${openChannelCount.toString(16).padStart(64, "0")}`,
        state: "ready",
        spendableBalance: fundingAmount - asset.channelReserve,
        reservedBalance: asset.channelReserve,
      });
    },
    async payInvoice(invoiceAddress) {
      const entry = [...invoices.entries()].find(
        ([, inv]) => inv.invoiceAddress === invoiceAddress,
      );
      if (!entry) throw new PaymentFailedError("unknown invoice");
      const [, inv] = entry;
      const ch = [...channels].reverse().find((c) => c.state === "ready");
      if (!ch || ch.spendableBalance < inv.amount) {
        throw new PaymentFailedError("channel balance too low");
      }
      ch.spendableBalance -= inv.amount;
      inv.status = "paid";
      receivedByBooth.set(
        inv.boothId,
        (receivedByBooth.get(inv.boothId) ?? 0n) + inv.amount,
      );
    },
  };

  return {
    routerGateway,
    boothAGateway: makeBoothGateway("booth-a", "aa"),
    boothBGateway: makeBoothGateway("booth-b", "bb"),
    walletGateway,
    getOpenChannelCount: () => openChannelCount,
    getReceivedByBooth: (boothId: string) => receivedByBooth.get(boothId) ?? 0n,
    getWalletBalance: () => walletBalance,
  };
}

test("3-node Option B flow: Booth A minute 1 + renewal, Stop, then Booth B from the same open channel", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 0, 1) });
  const net = createThreeNodeNetwork();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "chargetap-multibooth-"));
  const dbPath = path.join(tempDir, "chargetap.db");

  try {
    let db = new ChargeTapDatabase(dbPath);
    const makeService = (database: ChargeTapDatabase) =>
      createChargingService({
        merchantGateway: net.routerGateway,
        booths: [
          {
            id: "booth-a",
            label: "Booth A · Main Campus",
            routed: true,
            invoiceGateway: net.boothAGateway,
          },
          {
            id: "booth-b",
            label: "Booth B · Bus Terminal",
            routed: true,
            invoiceGateway: net.boothBGateway,
          },
        ],
        sessionStore: createSqliteSessionStore(database.getConnection()),
        timing: { idleChannelCloseDelayMs: 60_000, renewalLeadMs: 15_000 },
        onBackgroundFailure: (failure) => {
          throw failure;
        },
      });

    let service = makeService(db);

    // 1. Start continuous session on Booth A
    let viewA = await service.startSession(ACCOUNT_ID, {
      walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
      mode: "continuous",
      requestedMinutes: 1,
      assetId: CKB_ASSET.id,
      boothId: "booth-a",
    });
    assert.equal(viewA.boothId, "booth-a");
    assert.equal(viewA.boothLabel, "Booth A · Main Campus");
    assert.equal(viewA.pendingAction?.type, "open-channel");

    await net.walletGateway.openChannel({
      merchant: viewA.pendingAction.merchant,
      asset: CKB_ASSET,
      fundingAmount: BigInt(viewA.pendingAction.fundingAmount),
    });
    viewA = await service.readSession(ACCOUNT_ID, viewA.sessionId);
    assert.equal(viewA.pendingAction?.type, "pay-invoice");
    await net.walletGateway.payInvoice(viewA.pendingAction.invoiceAddress, { timeoutMs: 1000 });
    viewA = await service.readSession(ACCOUNT_ID, viewA.sessionId);
    assert.equal(viewA.paidMinutes, 1);
    assert.equal(viewA.payments.length, 1);

    // 2. Renewal for Booth A
    mock.timers.tick(45_000);
    await waitUntil(
      async () =>
        (await service.readSession(ACCOUNT_ID, viewA.sessionId)).pendingAction?.type ===
        "pay-invoice",
    );
    viewA = await service.readSession(ACCOUNT_ID, viewA.sessionId);
    assert.equal(viewA.pendingAction?.type, "pay-invoice");
    await net.walletGateway.payInvoice(viewA.pendingAction.invoiceAddress, { timeoutMs: 1000 });
    viewA = await service.readSession(ACCOUNT_ID, viewA.sessionId);
    assert.equal(viewA.paidMinutes, 2);
    assert.equal(viewA.payments.length, 2);

    // 3. Stop Booth A and reuse the channel before the idle close.
    const stopped = await service.stopSession(ACCOUNT_ID, viewA.sessionId);
    assert.equal(stopped.paidUntilEpochMs, Date.now());
    mock.timers.tick(30_000);
    for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r));

    // Simulate backend restart before Booth B session
    service.dispose();
    db.close();
    db = new ChargeTapDatabase(dbPath);
    service = makeService(db);
    await service.restoreTimers();

    const restoredA = await service.readSession(ACCOUNT_ID, viewA.sessionId);
    assert.equal(restoredA.boothId, "booth-a");
    assert.equal(restoredA.payments.length, 2);

    // 4. Pay Booth B from the SAME open channel (no second open-channel action)
    let viewB = await service.startSession(ACCOUNT_ID, {
      walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
      mode: "fixed-time",
      requestedMinutes: 1,
      assetId: CKB_ASSET.id,
      boothId: "booth-b",
    });
    assert.equal(viewB.boothId, "booth-b");
    assert.equal(viewB.boothLabel, "Booth B · Bus Terminal");
    assert.equal(viewB.pendingAction?.type, "pay-invoice");
    assert.equal(net.getOpenChannelCount(), 1);

    await net.walletGateway.payInvoice(viewB.pendingAction.invoiceAddress, { timeoutMs: 1000 });
    viewB = await service.readSession(ACCOUNT_ID, viewB.sessionId);
    assert.equal(viewB.paidMinutes, 1);
    assert.equal(viewB.payments.length, 1);

    assert.equal(net.getReceivedByBooth("booth-a"), 2n * SHANNONS_PER_CKB);
    assert.equal(net.getReceivedByBooth("booth-b"), 1n * SHANNONS_PER_CKB);

    service.dispose();
    db.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("HTTP /api/charging/booths is public, unknown boothId is rejected, and /health checks all booths", async () => {
  const net = createThreeNodeNetwork();
  let boothBHealthy = true;
  const db = new ChargeTapDatabase(":memory:");
  const service = createChargingService({
    merchantGateway: net.routerGateway,
    booths: [
      {
        id: "booth-a",
        label: "Booth A · Main Campus",
        routed: true,
        invoiceGateway: net.boothAGateway,
      },
      {
        id: "booth-b",
        label: "Booth B · Bus Terminal",
        routed: true,
        invoiceGateway: {
          ...net.boothBGateway,
          async readIdentity() {
            if (!boothBHealthy) throw new Error("Booth B RPC down");
            return net.boothBGateway.readIdentity();
          },
        },
      },
    ],
    sessionStore: createSqliteSessionStore(db.getConnection()),
  });

  const server = createHttpServer({} as never, { corsOrigin: "*" }, createChargingApi(service));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // Public booths list (no account header required)
    const boothsRes = await fetch(`${baseUrl}/api/charging/booths`);
    assert.equal(boothsRes.status, 200);
    const boothsBody = (await boothsRes.json()) as {
      booths: Array<{ id: string; label: string; routed: boolean }>;
    };
    assert.deepEqual(boothsBody.booths, [
      { id: "booth-a", label: "Booth A · Main Campus", routed: true },
      { id: "booth-b", label: "Booth B · Bus Terminal", routed: true },
    ]);

    // Unknown boothId rejected
    const badRes = await fetch(`${baseUrl}/api/charging/sessions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-chargetap-account-id": ACCOUNT_ID,
      },
      body: JSON.stringify({
        walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
        mode: "fixed-time",
        requestedMinutes: 1,
        assetId: CKB_ASSET.id,
        boothId: "booth-z",
      }),
    });
    assert.equal(badRes.status, 400);

    // Health checks Router + Booth A + Booth B
    const healthyRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthyRes.status, 200);
    const healthyBody = (await healthyRes.json()) as {
      ok: boolean;
      charging: { booths: Array<{ id: string; reachable: boolean }> };
    };
    assert.equal(healthyBody.ok, true);
    assert.equal(healthyBody.charging.booths.length, 2);

    boothBHealthy = false;
    const degradedRes = await fetch(`${baseUrl}/health`);
    assert.equal(degradedRes.status, 503);
    const degradedBody = (await degradedRes.json()) as {
      ok: boolean;
      charging: { booths: Array<{ id: string; reachable: boolean }> };
    };
    assert.equal(degradedBody.ok, false);
    assert.equal(degradedBody.charging.booths[1]?.reachable, false);
  } finally {
    service.dispose();
    db.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("routingFeeBufferShannons prevents routed charge when remaining channel balance lacks fee buffer", async () => {
  const net = createThreeNodeNetwork();
  const db = new ChargeTapDatabase(":memory:");
  const service = createChargingService({
    merchantGateway: net.routerGateway,
    booths: [
      {
        id: "booth-b",
        label: "Booth B · Bus Terminal",
        routed: true,
        invoiceGateway: net.boothBGateway,
      },
    ],
    sessionStore: createSqliteSessionStore(db.getConnection()),
    timing: { routingFeeBufferShannons: 1_000_000n },
  });

  try {
    // Open a channel with exactly 100 CKB reserve + 1 CKB spendable (lacks the 0.01 CKB fee buffer)
    await net.walletGateway.openChannel({
      merchant: await net.routerGateway.readIdentity(),
      asset: CKB_ASSET,
      fundingAmount: 101n * SHANNONS_PER_CKB,
    });

    const view = await service.startSession(ACCOUNT_ID, {
      walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
      mode: "fixed-time",
      requestedMinutes: 1,
      assetId: CKB_ASSET.id,
      boothId: "booth-b",
    });

    // Should close insufficient channel and request a fresh open-channel instead of risking routing fee failure
    assert.equal(view.pendingAction, null);
    const reopened = await service.readSession(ACCOUNT_ID, view.sessionId);
    assert.equal(reopened.pendingAction?.type, "open-channel");
  } finally {
    service.dispose();
    db.close();
  }
});

test("loadConfig parses Option B booth RPC URLs without altering chargingMerchant shape", () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "chargetap-cfg-booths-"));
  try {
    process.env.FIBER_MERCHANT_P2P_ADDRESS = "/ip4/127.0.0.1/tcp/8228/ws/p2p/QmRouter";
    process.env.FIBER_MERCHANT_RPC_URL = "http://127.0.0.1:8227";
    process.env.FIBER_BOOTH_A_RPC_URL = "http://127.0.0.1:8237";
    process.env.FIBER_BOOTH_A_LABEL = "Booth A · Library";
    process.env.FIBER_BOOTH_B_RPC_URL = "http://127.0.0.1:8247";
    process.env.FIBER_BOOTH_B_LABEL = "Booth B · Gate";

    const cfg = loadConfig(emptyDir);
    assert.deepEqual(cfg.chargingMerchant, {
      rpcUrl: "http://127.0.0.1:8227",
      rpcToken: undefined,
      peerAddress: "/ip4/127.0.0.1/tcp/8228/ws/p2p/QmRouter",
      timing: {},
    });
    assert.deepEqual(cfg.chargingBooths, [
      {
        id: "booth-a",
        label: "Booth A · Library",
        rpcUrl: "http://127.0.0.1:8237",
        routed: true,
      },
      {
        id: "booth-b",
        label: "Booth B · Gate",
        rpcUrl: "http://127.0.0.1:8247",
        routed: true,
      },
    ]);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("createHttpServer proxies WebSocket upgrade requests to fiberWsProxyTarget", async () => {
  const upstreamSockets = new Set<import("node:stream").Duplex>();
  const upstream = http.createServer();
  upstream.on("upgrade", (req, socket) => {
    upstreamSockets.add(socket);
    socket.on("close", () => upstreamSockets.delete(socket));
    const key = req.headers["sec-websocket-key"];
    assert.equal(typeof key, "string");
    const accept = crypto
      .createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    // Send an unmasked RFC 6455 text frame ("pong") back through the proxy.
    socket.write(Buffer.from([0x81, 0x04, ...Buffer.from("pong")]));
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = (upstream.address() as AddressInfo).port;

  const proxyServer = createHttpServer({} as never, {
    corsOrigin: "*",
    fiberWsProxyTarget: `127.0.0.1:${upstreamPort}`,
  });
  await new Promise<void>((r) => proxyServer.listen(0, "127.0.0.1", r));
  const proxyPort = (proxyServer.address() as AddressInfo).port;

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/`);
    const received = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WebSocket proxy timed out")), 3_000);
      ws.onmessage = (event) => {
        clearTimeout(timer);
        resolve(String(event.data));
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("WebSocket proxy error"));
      };
    });
    assert.equal(received, "pong");
    ws.close();
  } finally {
    for (const socket of upstreamSockets) socket.destroy();
    proxyServer.closeAllConnections();
    upstream.closeAllConnections();
    await new Promise<void>((r) => proxyServer.close(() => r()));
    await new Promise<void>((r) => upstream.close(() => r()));
  }
});
