import assert from "node:assert/strict";
import test from "node:test";
import { CKB_ASSET, RUSD_ASSET } from "../../src/fiber/channel/assets.ts";
import { createFiberJsonRpcClient } from "../../src/fiber/channel/jsonRpcClient.ts";
import { readOwnChannelBalances } from "../../src/fiber/channel/ownChannelBalances.ts";
import { startStubFiberRpcServer } from "../support/stubFiberRpcServer.ts";

test("sums the wallet's side of ready channels per asset", async () => {
  const server = await startStubFiberRpcServer({
    list_channels: () => ({
      channels: [
        { channel_id: "0x1", pubkey: "03a", state: { state_name: "ChannelReady" }, local_balance: "0x64", remote_balance: "0x0" },
        { channel_id: "0x2", pubkey: "03b", state: "CHANNEL_READY", local_balance: "0x1", remote_balance: "0x0" },
        { channel_id: "0x3", pubkey: "03a", state: "ChannelReady", local_balance: "0x5", remote_balance: "0x0", funding_udt_type_script: RUSD_ASSET.udtTypeScript },
        { channel_id: "0x4", pubkey: "03a", state: "AwaitingChannelReady", local_balance: "0x999", remote_balance: "0x0" },
        { channel_id: "0x5", pubkey: "03a", state: "Closed", local_balance: "0x999", remote_balance: "0x0" },
      ],
    }),
  });
  const balances = await readOwnChannelBalances({
    rpcClient: createFiberJsonRpcClient({ endpointUrl: server.endpointUrl }),
    assets: [CKB_ASSET, RUSD_ASSET],
  });
  assert.deepEqual(balances, { ckb: 101n, rusd: 5n });
  await server.close();
});
