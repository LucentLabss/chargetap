import assert from "node:assert/strict";
import test from "node:test";
import { CKB_ASSET, RUSD_ASSET } from "../../src/fiber/channel/assets.ts";
import { createFiberJsonRpcClient } from "../../src/fiber/channel/jsonRpcClient.ts";
import { createWalletNodeGateway, PaymentFailedError } from "../../src/fiber/channel/walletNodeGateway.ts";
import { startStubFiberRpcServer, type StubRpcHandlers } from "../support/stubFiberRpcServer.ts";

const MERCHANT = { publicKey: "03merchant", peerAddress: "/ip4/203.0.113.10/tcp/8228/p2p/QmMerchant" };

async function startWalletStub(handlers: StubRpcHandlers) {
  const server = await startStubFiberRpcServer(handlers);
  const gateway = createWalletNodeGateway({
    createRpcClient: () => createFiberJsonRpcClient({ endpointUrl: server.endpointUrl }),
    paymentPollIntervalMs: 5,
  });
  return { server, gateway };
}

test("connects to the merchant only when not already a peer", async () => {
  const peers = [{ pubkey: "03other" }];
  const { server, gateway } = await startWalletStub({
    list_peers: () => ({ peers }),
    connect_peer: () => null,
  });
  await gateway.connectToMerchant(MERCHANT);
  peers.push({ pubkey: MERCHANT.publicKey });
  await gateway.connectToMerchant(MERCHANT);
  assert.deepEqual(
    server.calls.filter((call) => call.method === "connect_peer"),
    [{ method: "connect_peer", parameters: { pubkey: "03merchant", address: MERCHANT.peerAddress, save: true } }],
  );
  await server.close();
});

test("opens a private one-way channel funded in hex", async () => {
  const { server, gateway } = await startWalletStub({ open_channel: () => ({ temporary_channel_id: "0xtemp" }) });
  await gateway.openChannel({ merchant: MERCHANT, asset: CKB_ASSET, fundingAmount: 255n });
  await gateway.openChannel({ merchant: MERCHANT, asset: RUSD_ASSET, fundingAmount: 16n });
  assert.deepEqual(server.calls[0]?.parameters, {
    pubkey: "03merchant",
    funding_amount: "0xff",
    public: false,
    one_way: true,
  });
  assert.deepEqual(server.calls[1]?.parameters, {
    pubkey: "03merchant",
    funding_amount: "0x10",
    public: false,
    one_way: true,
    funding_udt_type_script: RUSD_ASSET.udtTypeScript,
  });
  await server.close();
});

test("reads the wallet node's public key", async () => {
  const { server, gateway } = await startWalletStub({ node_info: () => ({ pubkey: "03wallet" }) });
  assert.equal(await gateway.readNodePublicKey(), "03wallet");
  await server.close();
});

test("pays an invoice and waits for the payment to succeed", async () => {
  const statuses = ["Inflight", "Success"];
  const { server, gateway } = await startWalletStub({
    send_payment: () => ({ payment_hash: "0xhash", status: "Created" }),
    get_payment: () => ({ payment_hash: "0xhash", status: statuses.shift() }),
  });
  await gateway.payInvoice("fibt1abc", { timeoutMs: 2000 });
  assert.deepEqual(server.calls[0], { method: "send_payment", parameters: { invoice: "fibt1abc" } });
  await server.close();
});

test("fails when the payment fails", async () => {
  const { server, gateway } = await startWalletStub({
    send_payment: () => ({ payment_hash: "0xhash", status: "Created" }),
    get_payment: () => ({ payment_hash: "0xhash", status: "Failed", failed_error: "no route" }),
  });
  await assert.rejects(gateway.payInvoice("fibt1abc", { timeoutMs: 2000 }), PaymentFailedError);
  await server.close();
});
