import assert from "node:assert/strict";
import test from "node:test";
import { CKB_ASSET } from "../../src/fiber/channel/assets.ts";
import { createFiberJsonRpcClient } from "../../src/fiber/channel/jsonRpcClient.ts";
import { createMerchantNodeGateway } from "../../src/fiber/channel/merchantNodeGateway.ts";

const liveRpcUrl = process.env.FIBER_LIVE_RPC_URL;

test("a real Fiber node issues invoices and reports their status", { skip: !liveRpcUrl }, async () => {
  const gateway = createMerchantNodeGateway({
    rpcClient: createFiberJsonRpcClient({ endpointUrl: liveRpcUrl! }),
    publicPeerAddress: "/ip4/127.0.0.1/tcp/8228/p2p/QmLive",
    invoiceCurrency: "Fibt",
  });
  const identity = await gateway.readIdentity();
  assert.match(identity.publicKey, /^[0-9a-f]{66}$/);
  const invoice = await gateway.createInvoice({
    amount: CKB_ASSET.pricePerMinute,
    asset: CKB_ASSET,
    description: "live integration check",
    expirySeconds: 60,
  });
  assert.match(invoice.invoiceAddress, /^fibt/);
  assert.equal(await gateway.readInvoiceStatus(invoice.paymentHash), "open");
  assert.equal(await gateway.readChannelWithPeer(identity.publicKey, CKB_ASSET), null);
});
