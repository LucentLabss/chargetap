import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { afterEach, test } from "node:test";
import { loadConfig } from "../../src/config.ts";

const MERCHANT_VARIABLES = [
  "FIBER_MERCHANT_P2P_ADDRESS",
  "FIBER_MERCHANT_RPC_URL",
  "FIBER_MERCHANT_RPC_TOKEN",
  "CHARGING_IDLE_CHANNEL_CLOSE_DELAY_MS",
];

afterEach(() => {
  for (const name of MERCHANT_VARIABLES) delete process.env[name];
});

function loadConfigFromEmptyDirectory() {
  return loadConfig(fs.mkdtempSync(`${os.tmpdir()}/chargetap-config-`));
}

test("charging is disabled until the merchant peer address is configured", () => {
  assert.equal(loadConfigFromEmptyDirectory().chargingMerchant, null);
});

test("reads the merchant node and timing overrides", () => {
  process.env.FIBER_MERCHANT_P2P_ADDRESS = "/ip4/203.0.113.10/tcp/8228/p2p/QmMerchant";
  process.env.FIBER_MERCHANT_RPC_URL = "http://127.0.0.1:9000";
  process.env.CHARGING_IDLE_CHANNEL_CLOSE_DELAY_MS = "5000";
  assert.deepEqual(loadConfigFromEmptyDirectory().chargingMerchant, {
    rpcUrl: "http://127.0.0.1:9000",
    rpcToken: undefined,
    peerAddress: "/ip4/203.0.113.10/tcp/8228/p2p/QmMerchant",
    timing: { idleChannelCloseDelayMs: 5000 },
  });
});
