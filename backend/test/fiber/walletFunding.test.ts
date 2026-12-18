import assert from "node:assert/strict";
import test from "node:test";
import { CKB_ASSET, RUSD_ASSET } from "../../src/fiber/channel/assets.ts";
import { encodeCkbFullAddress, resolveNetworkPrefixForInvoiceCurrency } from "../../src/fiber/channel/fundingAddress.ts";
import { createFiberJsonRpcClient, type FiberJsonRpcClient } from "../../src/fiber/channel/jsonRpcClient.ts";
import { readOnChainBalance } from "../../src/fiber/channel/onChainBalance.ts";
import { createWalletNodeGateway } from "../../src/fiber/channel/walletNodeGateway.ts";
import { startStubFiberRpcServer } from "../support/stubFiberRpcServer.ts";

const SECP256K1_LOCK = {
  code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
  hash_type: "type",
  args: "0xb39bbc0b3673c7d36450bc14cfcdad2d559c6c64",
};

test("encodes a lock script as a CKB full-format address", () => {
  assert.equal(
    encodeCkbFullAddress(SECP256K1_LOCK, "ckb"),
    "ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqdnnw7qkdnnclfkg59uzn8umtfd2kwxceqxwquc4",
  );
});

test("uses the testnet prefix for Fibt invoices", () => {
  assert.equal(resolveNetworkPrefixForInvoiceCurrency("Fibt"), "ckt");
  assert.equal(resolveNetworkPrefixForInvoiceCurrency("Fibb"), "ckb");
  assert.match(encodeCkbFullAddress(SECP256K1_LOCK, "ckt"), /^ckt1qzda0cr08m85/);
});

test("reads the wallet node's public key and funding lock script", async () => {
  const server = await startStubFiberRpcServer({
    node_info: () => ({ pubkey: "03wallet", default_funding_lock_script: SECP256K1_LOCK }),
  });
  const gateway = createWalletNodeGateway({
    createRpcClient: () => createFiberJsonRpcClient({ endpointUrl: server.endpointUrl }),
    paymentPollIntervalMs: 5,
  });
  assert.deepEqual(await gateway.readNodeProfile(), { publicKey: "03wallet", fundingLockScript: SECP256K1_LOCK });
  await server.close();
});

test("reads the CKB balance from the indexer", async () => {
  const server = await startStubFiberRpcServer({ get_cells_capacity: () => ({ capacity: "0x2540be400" }) });
  const balance = await readOnChainBalance({
    indexerClient: createFiberJsonRpcClient({ endpointUrl: server.endpointUrl }),
    lockScript: SECP256K1_LOCK,
    asset: CKB_ASSET,
  });
  assert.equal(balance, 10_000_000_000n);
  assert.deepEqual(server.calls[0]?.parameters, { script: SECP256K1_LOCK, script_type: "lock" });
  await server.close();
});

test("sums little-endian UDT amounts across cells", async () => {
  const client: FiberJsonRpcClient = {
    call: async () => {
      throw new Error("unused");
    },
    callWithPositionalParameters: (async (_method: string, parameters: unknown[]) => {
      assert.equal(parameters[1], "asc");
      return {
        objects: [
          { output_data: "0x00e1f505000000000000000000000000" },
          { output_data: "0x0065cd1d000000000000000000000000" },
        ],
        last_cursor: "0x",
      };
    }) as FiberJsonRpcClient["callWithPositionalParameters"],
  };
  const balance = await readOnChainBalance({ indexerClient: client, lockScript: SECP256K1_LOCK, asset: RUSD_ASSET });
  assert.equal(balance, 100_000_000n + 500_000_000n);
});
