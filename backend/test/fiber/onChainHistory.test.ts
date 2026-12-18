import assert from "node:assert/strict";
import test from "node:test";
import { CKB_ASSET, RUSD_ASSET } from "../../src/fiber/channel/assets.ts";
import { createFiberJsonRpcClient } from "../../src/fiber/channel/jsonRpcClient.ts";
import { readFundingHistory } from "../../src/fiber/channel/onChainHistory.ts";
import { startStubFiberRpcServer } from "../support/stubFiberRpcServer.ts";

const SECP_CODE_HASH = "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8";
const OUR_LOCK = { code_hash: SECP_CODE_HASH, hash_type: "type", args: "0xaaaa" };
const FRIEND_LOCK = { code_hash: SECP_CODE_HASH, hash_type: "type", args: "0xbbbb" };
const MUSIG_LOCK = { code_hash: "0x5555", hash_type: "type", args: "0xcccc" };

function transaction(options: {
  inputs: Array<{ hash: string; index: string }>;
  outputs: Array<{ capacity: string; lock: object; type?: object | null }>;
  outputsData?: string[];
  blockHash?: string | null;
  status?: string;
}) {
  return {
    transaction: {
      inputs: options.inputs.map(({ hash, index }) => ({ previous_output: { tx_hash: hash, index } })),
      outputs: options.outputs.map(({ capacity, lock, type }) => ({ capacity, lock, type: type ?? null })),
      outputs_data: options.outputsData ?? options.outputs.map(() => "0x"),
    },
    tx_status: { status: options.status ?? "committed", block_hash: options.blockHash === undefined ? "0xblock" : options.blockHash },
  };
}

test("lists deposits and channel refunds, skipping the wallet's own spends and unconfirmed transactions", async () => {
  const transactions: Record<string, ReturnType<typeof transaction>> = {
    "0xfriendFunding": transaction({ inputs: [], outputs: [{ capacity: "0x1", lock: FRIEND_LOCK }] }),
    "0xdeposit": transaction({
      inputs: [{ hash: "0xfriendFunding", index: "0x0" }],
      outputs: [{ capacity: "0x2540be400", lock: OUR_LOCK }, { capacity: "0x1", lock: FRIEND_LOCK }],
    }),
    "0xchannelFunding": transaction({ inputs: [], outputs: [{ capacity: "0x1", lock: MUSIG_LOCK }] }),
    "0xrefund": transaction({
      inputs: [{ hash: "0xchannelFunding", index: "0x0" }],
      outputs: [{ capacity: "0x1dcd65000", lock: OUR_LOCK }],
    }),
    "0xopenChannel": transaction({
      inputs: [{ hash: "0xdeposit", index: "0x0" }],
      outputs: [{ capacity: "0x5", lock: OUR_LOCK }],
    }),
    "0xpending": transaction({ inputs: [], outputs: [{ capacity: "0x9", lock: OUR_LOCK }], status: "pending", blockHash: null }),
    "0xudtDeposit": transaction({
      inputs: [{ hash: "0xfriendFunding", index: "0x0" }],
      outputs: [{ capacity: "0x1", lock: OUR_LOCK, type: RUSD_ASSET.udtTypeScript }],
      outputsData: ["0x00e1f505000000000000000000000000"],
    }),
  };
  const server = await startStubFiberRpcServer({
    get_transactions: () => ({
      objects: ["0xdeposit", "0xrefund", "0xopenChannel", "0xpending", "0xudtDeposit"].map((tx_hash) => ({ tx_hash })),
    }),
    get_transaction: (hash: string) => transactions[hash],
    get_header: () => ({ timestamp: "0x19a00000000" }),
  });
  const history = await readFundingHistory({
    rpcClient: createFiberJsonRpcClient({ endpointUrl: server.endpointUrl }),
    lockScript: OUR_LOCK,
    assets: [CKB_ASSET, RUSD_ASSET],
  });
  assert.deepEqual(
    history.map(({ transactionHash, kind, assetId, amount }) => ({ transactionHash, kind, assetId, amount })),
    [
      { transactionHash: "0xdeposit", kind: "deposit", assetId: "ckb", amount: 10_000_000_000n },
      { transactionHash: "0xrefund", kind: "channel-refund", assetId: "ckb", amount: 8_000_000_000n },
      { transactionHash: "0xudtDeposit", kind: "deposit", assetId: "rusd", amount: 100_000_000n },
    ],
  );
  assert.equal(history[0]?.timestampMs, Number(0x19a00000000n));
  await server.close();
});
