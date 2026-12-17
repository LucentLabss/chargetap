import { expect, test } from "vitest";
import { CKB_ASSET } from "../src/core/fiber/assets";
import { createFiberJsonRpcClient } from "../src/core/fiber/jsonRpcClient";
import { createMerchantNodeGateway } from "../src/core/fiber/merchantNodeGateway";

const liveRpcUrl = process.env.FIBER_LIVE_RPC_URL;

test.skipIf(!liveRpcUrl)("a real Fiber node issues invoices and reports their status", async () => {
  const gateway = createMerchantNodeGateway({
    rpcClient: createFiberJsonRpcClient({ endpointUrl: liveRpcUrl! }),
    publicPeerAddress: "/ip4/127.0.0.1/tcp/8228/p2p/QmLive",
    invoiceCurrency: "Fibt",
  });
  const identity = await gateway.readIdentity();
  expect(identity.publicKey).toMatch(/^[0-9a-f]{66}$/);
  const invoice = await gateway.createInvoice({
    amount: CKB_ASSET.pricePerMinute,
    asset: CKB_ASSET,
    description: "live integration check",
    expirySeconds: 60,
  });
  expect(invoice.invoiceAddress).toMatch(/^fibt/);
  expect(await gateway.readInvoiceStatus(invoice.paymentHash)).toBe("open");
  expect(await gateway.readChannelWithPeer(identity.publicKey, CKB_ASSET)).toBeNull();
});
