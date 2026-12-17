import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { createApp } from "../src/app";
import { createGracefulShutdown } from "../src/shutdown";
import type { Logger } from "../src/logger";
import { ACCOUNT_ID_HEADER, resolveAccountIdFromHeader } from "../src/middleware/requireAccount";
import { SIMULATED_WALLET_NODE_PUBLIC_KEY } from "../src/core/fiber/simulatedFiberNetwork";
import { createServiceHarness } from "./serviceHarness";

const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const START_BODY = { walletNodePublicKey: SIMULATED_WALLET_NODE_PUBLIC_KEY, mode: "fixed-time", requestedMinutes: 1, assetId: "ckb" };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function startApi(options: { shuttingDown?: () => boolean } = {}) {
  const harness = createServiceHarness();
  const app = createApp({
    chargingService: harness.service,
    resolveAccountId: resolveAccountIdFromHeader,
    logger: silentLogger,
    isShuttingDown: options.shuttingDown,
  });
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  cleanups.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  cleanups.push(() => harness.service.dispose());
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (path: string, init: { method?: string; account?: string | null; body?: unknown; rawBody?: string } = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.account === null ? {} : { [ACCOUNT_ID_HEADER]: init.account ?? "account-under-test" }),
        ...(init.body !== undefined || init.rawBody !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: init.rawBody ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
    });
  return { ...harness, send, server };
}

test("reports liveness", async () => {
  const { send } = await startApi();
  const response = await send("/health", { account: null });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
});

test("reports unavailable once shutdown has begun", async () => {
  const { send } = await startApi({ shuttingDown: () => true });
  expect((await send("/health", { account: null })).status).toBe(503);
});

test("rejects charging requests without an account", async () => {
  const { send } = await startApi();
  expect((await send("/api/charging/sessions", { method: "POST", account: null, body: START_BODY })).status).toBe(401);
});

test("starts a session and reads it back", async () => {
  const { send } = await startApi();
  const started = await send("/api/charging/sessions", { method: "POST", body: START_BODY });
  const view = await started.json();
  expect(started.status).toBe(201);
  expect(view.pendingAction.type).toBe("open-channel");
  const read = await send(`/api/charging/sessions/${view.sessionId}`);
  expect(read.status).toBe(200);
  expect((await read.json()).sessionId).toBe(view.sessionId);
});

test("answers 400 for invalid or unreadable requests", async () => {
  const { send } = await startApi();
  const invalidAsset = await send("/api/charging/sessions", { method: "POST", body: { ...START_BODY, assetId: "doge" } });
  expect(invalidAsset.status).toBe(400);
  expect((await invalidAsset.json()).message).toMatch(/assetId/);
  expect((await send("/api/charging/sessions", { method: "POST" })).status).toBe(400);
  expect((await send("/api/charging/sessions", { method: "POST", rawBody: "{not json" })).status).toBe(400);
});

test("answers 404 for unknown sessions and routes", async () => {
  const { send } = await startApi();
  expect((await send("/api/charging/sessions/missing")).status).toBe(404);
  expect((await send("/api/charging/sessions/missing/extend", { method: "POST" })).status).toBe(404);
  expect((await send("/api/elsewhere")).status).toBe(404);
});

test("keeps sessions private to the account that started them", async () => {
  const { send } = await startApi();
  const view = await (await send("/api/charging/sessions", { method: "POST", body: START_BODY })).json();
  expect((await send(`/api/charging/sessions/${view.sessionId}`, { account: "someone-else" })).status).toBe(404);
});

test("stops and extends through their routes", async () => {
  const { send, startSession, settleSession } = await startApi();
  const paid = await settleSession(await startSession("tap-to-extend", 1));
  const extended = await send(`/api/charging/sessions/${paid.sessionId}/extend`, { method: "POST" });
  expect(extended.status).toBe(200);
  expect((await extended.json()).pendingAction.type).toBe("pay-invoice");
  const stopped = await send(`/api/charging/sessions/${paid.sessionId}/stop`, { method: "POST" });
  expect((await stopped.json()).stopped).toBe(true);
});

test("finishes in-flight requests and then stops accepting connections on shutdown", async () => {
  const { server, service } = await startApi();
  const exitCodes: number[] = [];
  let cleanedUp = false;
  const shutdown = createGracefulShutdown({
    server,
    timeoutMs: 2000,
    logger: silentLogger,
    cleanup: () => {
      cleanedUp = true;
      service.dispose();
    },
    exit: (exitCode) => void exitCodes.push(exitCode),
  });
  const port = (server.address() as AddressInfo).port;
  await shutdown("test");
  expect(cleanedUp).toBe(true);
  expect(exitCodes).toEqual([0]);
  await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
});
