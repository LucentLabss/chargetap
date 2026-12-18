import { encodeAmountAsHex } from "./amounts.ts";
import type { FiberJsonRpcClient } from "./jsonRpcClient.ts";
import {
  channelFundsAsset,
  interpretInvoiceStatus,
  pickMostRecentOpenChannel,
  toPaymentChannel,
  type RawChannel,
  type RawInvoiceResult,
  type RawNodeInfo,
} from "./rpcShapes.ts";
import type { InvoiceStatus, MerchantFiberGateway } from "./types.ts";

const COOPERATIVE_CLOSE_FEE_RATE_SHANNONS_PER_KILOWEIGHT = 1000n;

export function createMerchantNodeGateway(options: {
  rpcClient: FiberJsonRpcClient;
  publicPeerAddress: string;
  invoiceCurrency: string;
}): MerchantFiberGateway {
  const { rpcClient, publicPeerAddress, invoiceCurrency } = options;

  async function readInvoiceStatus(paymentHash: string): Promise<InvoiceStatus> {
    const invoice = await rpcClient.call<RawInvoiceResult>("get_invoice", { payment_hash: paymentHash });
    return interpretInvoiceStatus(invoice.status ?? "open");
  }

  return {
    async readIdentity() {
      const nodeInfo = await rpcClient.call<RawNodeInfo>("node_info");
      return { publicKey: nodeInfo.pubkey, peerAddress: publicPeerAddress };
    },

    async createInvoice({ amount, asset, description, expirySeconds }) {
      const invoice = await rpcClient.call<RawInvoiceResult>("new_invoice", {
        amount: encodeAmountAsHex(amount),
        currency: invoiceCurrency,
        description,
        expiry: encodeAmountAsHex(BigInt(expirySeconds)),
        ...(asset.udtTypeScript ? { udt_type_script: asset.udtTypeScript } : {}),
      });
      return { invoiceAddress: invoice.invoice_address, paymentHash: invoice.invoice.data.payment_hash };
    },

    readInvoiceStatus,

    async readChannelWithPeer(peerPublicKey, asset) {
      const { channels } = await rpcClient.call<{ channels: RawChannel[] }>("list_channels", {
        pubkey: peerPublicKey,
      });
      const channel = pickMostRecentOpenChannel(channels.filter((rawChannel) => channelFundsAsset(rawChannel, asset)));
      return channel ? toPaymentChannel(channel, asset) : null;
    },

    async closeChannelCooperatively(channelId) {
      const nodeInfo = await rpcClient.call<RawNodeInfo>("node_info");
      await rpcClient.call("shutdown_channel", {
        channel_id: channelId,
        close_script: nodeInfo.default_funding_lock_script,
        fee_rate: encodeAmountAsHex(COOPERATIVE_CLOSE_FEE_RATE_SHANNONS_PER_KILOWEIGHT),
        force: false,
      });
    },
  };
}
