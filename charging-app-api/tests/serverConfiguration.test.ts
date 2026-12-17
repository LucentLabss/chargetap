import { expect, test } from "vitest";
import { loadServerConfiguration, ServerConfigurationError } from "../src/config/serverConfiguration";

const REQUIRED = { FIBER_MERCHANT_P2P_ADDRESS: "/ip4/203.0.113.10/tcp/8228/p2p/QmMerchant" };

test("applies defaults when only the required variable is set", () => {
  expect(loadServerConfiguration(REQUIRED)).toEqual({
    host: "127.0.0.1",
    port: 4000,
    shutdownTimeoutMs: 10_000,
    merchantRpcUrl: "http://127.0.0.1:8227",
    merchantRpcAuthToken: undefined,
    merchantPeerAddress: REQUIRED.FIBER_MERCHANT_P2P_ADDRESS,
    invoiceCurrency: "Fibt",
  });
});

test("reads every override", () => {
  const configuration = loadServerConfiguration({
    ...REQUIRED,
    HOST: "0.0.0.0",
    PORT: "8080",
    SHUTDOWN_TIMEOUT_MS: "500",
    FIBER_MERCHANT_RPC_URL: "http://node:8227",
    FIBER_MERCHANT_RPC_AUTH_TOKEN: "token",
    FIBER_INVOICE_CURRENCY: "Fibb",
  });
  expect(configuration).toMatchObject({
    host: "0.0.0.0",
    port: 8080,
    shutdownTimeoutMs: 500,
    merchantRpcUrl: "http://node:8227",
    merchantRpcAuthToken: "token",
    invoiceCurrency: "Fibb",
  });
});

test("requires the merchant peer address", () => {
  expect(() => loadServerConfiguration({})).toThrow(ServerConfigurationError);
});

test("rejects numbers that are not positive integers", () => {
  for (const PORT of ["0", "-1", "abc", "1.5"]) {
    expect(() => loadServerConfiguration({ ...REQUIRED, PORT })).toThrow(/PORT/);
  }
});
