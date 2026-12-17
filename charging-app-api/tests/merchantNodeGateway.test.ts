import { expect, test } from "vitest";
import { CKB_ASSET, RUSD_ASSET } from "../src/core/fiber/assets";
import { createFiberJsonRpcClient, FiberRpcError } from "../src/core/fiber/jsonRpcClient";
import { createMerchantNodeGateway } from "../src/core/fiber/merchantNodeGateway";
import { startStubFiberRpcServer } from "./stubFiberRpcServer";

const DEFAULT_LOCK_SCRIPT = { code_hash: "0xabc", hash_type: "type", args: "0x01" };
const PAYMENT_HASH = "0x939186ce1c897908738ba7835b0479398544e78f81175220666009bf767c24f4";

async function startMerchantStub(invoiceStatuses: string[], rawChannels: object[] = []) {
  const remainingStatuses = [...invoiceStatuses];
  const server = await startStubFiberRpcServer({
    node_info: () => ({ pubkey: "03merchant", default_funding_lock_script: DEFAULT_LOCK_SCRIPT }),
    new_invoice: () => ({ invoice_address: "fibt1abc", invoice: { data: { payment_hash: PAYMENT_HASH } } }),
    get_invoice: () => ({ status: remainingStatuses.length > 1 ? remainingStatuses.shift() : remainingStatuses[0] }),
    shutdown_channel: () => null,
    list_channels: () => ({ channels: rawChannels }),
  });
  const gateway = createMerchantNodeGateway({
    rpcClient: createFiberJsonRpcClient({ endpointUrl: server.endpointUrl }),
    publicPeerAddress: "/ip4/203.0.113.10/tcp/8228/p2p/QmMerchant",
    invoiceCurrency: "Fibt",
  });
  return { server, gateway };
}

test("reads identity with the configured public peer address", async () => {
  const { server, gateway } = await startMerchantStub(["open"]);
  expect(await gateway.readIdentity()).toEqual({
    publicKey: "03merchant",
    peerAddress: "/ip4/203.0.113.10/tcp/8228/p2p/QmMerchant",
  });
  await server.close();
});

test("creates CKB and UDT invoices with hex amounts", async () => {
  const { server, gateway } = await startMerchantStub(["open"]);
  const issued = await gateway.createInvoice({ amount: 255n, asset: CKB_ASSET, description: "d", expirySeconds: 300 });
  await gateway.createInvoice({ amount: 16n, asset: RUSD_ASSET, description: "d", expirySeconds: 300 });
  expect(issued).toEqual({ invoiceAddress: "fibt1abc", paymentHash: PAYMENT_HASH });
  expect(server.calls[0]).toEqual({
    method: "new_invoice",
    parameters: { amount: "0xff", currency: "Fibt", description: "d", expiry: "0x12c" },
  });
  expect(server.calls[1].parameters).toMatchObject({ amount: "0x10", udt_type_script: RUSD_ASSET.udtTypeScript });
  await server.close();
});

test("reports each invoice status the node returns", async () => {
  const { server, gateway } = await startMerchantStub(["open", "received", "paid", "expired"]);
  const statuses = [];
  for (let read = 0; read < 4; read++) statuses.push(await gateway.readInvoiceStatus(PAYMENT_HASH));
  expect(statuses).toEqual(["open", "received", "paid", "expired"]);
  await server.close();
});

test("reads the newest live channel with the wallet and reports the wallet's balance", async () => {
  const { server, gateway } = await startMerchantStub(["open"], [
    { channel_id: "0xold", pubkey: "03wallet", state: { state_name: "CHANNEL_READY" }, remote_balance: "0x10", created_at: "0x1" },
    { channel_id: "0xnew", pubkey: "03wallet", state: { state_name: "ChannelReady" }, remote_balance: "0x20", created_at: "0x2" },
    { channel_id: "0xclosed", pubkey: "03wallet", state: { state_name: "CLOSED" }, remote_balance: "0x30", created_at: "0x3" },
    { channel_id: "0xudt", pubkey: "03wallet", state: "ChannelReady", remote_balance: "0x40", created_at: "0x4", funding_udt_type_script: RUSD_ASSET.udtTypeScript },
  ]);
  expect(await gateway.readChannelWithPeer("03wallet", CKB_ASSET)).toEqual({
    channelId: "0xnew",
    counterpartyPublicKey: "03wallet",
    assetId: "ckb",
    state: "ready",
    spendableBalance: 32n,
  });
  expect((await gateway.readChannelWithPeer("03wallet", RUSD_ASSET))?.channelId).toBe("0xudt");
  expect(server.calls.at(-1)).toEqual({ method: "list_channels", parameters: { pubkey: "03wallet" } });
  await server.close();
});

test("reports channels that are still opening, shutting down or absent", async () => {
  const states = ["AWAITING_CHANNEL_READY", "SHUTTING_DOWN"];
  const server = await startStubFiberRpcServer({
    list_channels: () => ({
      channels: states.length
        ? [{ channel_id: "0x1", pubkey: "03wallet", state: { state_name: states.shift() }, remote_balance: "0x1" }]
        : [],
    }),
  });
  const gateway = createMerchantNodeGateway({
    rpcClient: createFiberJsonRpcClient({ endpointUrl: server.endpointUrl }),
    publicPeerAddress: "/ip4/203.0.113.10/tcp/8228/p2p/QmMerchant",
    invoiceCurrency: "Fibt",
  });
  expect((await gateway.readChannelWithPeer("03wallet", CKB_ASSET))?.state).toBe("opening");
  expect((await gateway.readChannelWithPeer("03wallet", CKB_ASSET))?.state).toBe("closing");
  expect(await gateway.readChannelWithPeer("03wallet", CKB_ASSET)).toBeNull();
  await server.close();
});

test("closes channels cooperatively into the merchant's default lock script", async () => {
  const { server, gateway } = await startMerchantStub(["open"]);
  await gateway.closeChannelCooperatively("0xchannel");
  expect(server.calls.at(-1)).toEqual({
    method: "shutdown_channel",
    parameters: { channel_id: "0xchannel", close_script: DEFAULT_LOCK_SCRIPT, fee_rate: "0x3e8", force: false },
  });
  await server.close();
});

test("surfaces JSON-RPC errors", async () => {
  const server = await startStubFiberRpcServer({});
  const client = createFiberJsonRpcClient({ endpointUrl: server.endpointUrl });
  await expect(client.call("node_info")).rejects.toBeInstanceOf(FiberRpcError);
  await server.close();
});
