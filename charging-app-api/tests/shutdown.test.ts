import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "vitest";
import type { Logger } from "../src/logger";
import { createGracefulShutdown } from "../src/shutdown";

const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

function listen(handler: Parameters<typeof createServer>[1]) {
  const server = createServer(handler);
  return new Promise<{ server: typeof server; port: number }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port })),
  );
}

test("lets a slow in-flight request finish before exiting cleanly", async () => {
  const { server, port } = await listen((_request, response) => {
    setTimeout(() => response.end("finished"), 150);
  });
  const exitCodes: number[] = [];
  const shutdown = createGracefulShutdown({
    server,
    timeoutMs: 2000,
    logger: silentLogger,
    cleanup: () => undefined,
    exit: (exitCode) => void exitCodes.push(exitCode),
  });

  const inFlight = fetch(`http://127.0.0.1:${port}/`).then((response) => response.text());
  await new Promise((resolve) => setTimeout(resolve, 30));
  await shutdown("test");

  expect(await inFlight).toBe("finished");
  expect(exitCodes).toEqual([0]);
});

test("forces remaining connections closed and exits with failure after the timeout", async () => {
  const { server, port } = await listen(() => undefined);
  const exitCodes: number[] = [];
  const shutdown = createGracefulShutdown({
    server,
    timeoutMs: 80,
    logger: silentLogger,
    cleanup: () => undefined,
    exit: (exitCode) => void exitCodes.push(exitCode),
  });
  const stuckRequest = fetch(`http://127.0.0.1:${port}/`).catch((failure) => failure);
  await new Promise((resolve) => setTimeout(resolve, 30));
  void shutdown("test");
  expect(await stuckRequest).toBeInstanceOf(Error);
  expect(exitCodes).toEqual([1]);
});

test("runs cleanup once even when shutdown is requested twice", async () => {
  const { server } = await listen((_request, response) => response.end());
  let cleanupRuns = 0;
  const shutdown = createGracefulShutdown({
    server,
    timeoutMs: 2000,
    logger: silentLogger,
    cleanup: () => void cleanupRuns++,
    exit: () => undefined,
  });
  await Promise.all([shutdown("first"), shutdown("second")]);
  expect(cleanupRuns).toBe(1);
});

test("reports a failing cleanup as a failed shutdown", async () => {
  const { server } = await listen((_request, response) => response.end());
  const exitCodes: number[] = [];
  await createGracefulShutdown({
    server,
    timeoutMs: 2000,
    logger: silentLogger,
    cleanup: () => {
      throw new Error("cleanup failed");
    },
    exit: (exitCode) => void exitCodes.push(exitCode),
  })("test");
  expect(exitCodes).toEqual([1]);
});
