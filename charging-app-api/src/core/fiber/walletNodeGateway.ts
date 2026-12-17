import { encodeAmountAsHex } from "./amounts";
import type { FiberJsonRpcClient } from "./jsonRpcClient";
import { pollUntil } from "./pollUntil";
import type { RawNodeInfo, RawPayment, RawPeer } from "./rpcShapes";
import type { WalletFiberGateway } from "./types";

export class PaymentFailedError extends Error {
  constructor(reason: string | null | undefined) {
    super(`Fiber payment failed${reason ? `: ${reason}` : ""}`);
    this.name = "PaymentFailedError";
  }
}

export function createWalletNodeGateway(options: {
  createRpcClient: () => FiberJsonRpcClient;
  paymentPollIntervalMs: number;
}): WalletFiberGateway {
  const { createRpcClient, paymentPollIntervalMs } = options;

  return {
    async readNodePublicKey() {
      const nodeInfo = await createRpcClient().call<RawNodeInfo>("node_info");
      return nodeInfo.pubkey;
    },

    async connectToMerchant({ publicKey, peerAddress }) {
      const rpcClient = createRpcClient();
      const { peers } = await rpcClient.call<{ peers: RawPeer[] }>("list_peers");
      if (peers.some((peer) => peer.pubkey === publicKey)) return;
      await rpcClient.call("connect_peer", { pubkey: publicKey, address: peerAddress, save: true });
    },

    async openChannel({ merchant, asset, fundingAmount }) {
      await createRpcClient().call("open_channel", {
        pubkey: merchant.publicKey,
        funding_amount: encodeAmountAsHex(fundingAmount),
        public: false,
        one_way: true,
        ...(asset.udtTypeScript ? { funding_udt_type_script: asset.udtTypeScript } : {}),
      });
    },

    async payInvoice(invoiceAddress, { timeoutMs, signal }) {
      const rpcClient = createRpcClient();
      const { payment_hash: paymentHash } = await rpcClient.call<RawPayment>("send_payment", {
        invoice: invoiceAddress,
      });
      const finalPayment = await pollUntil({
        description: `payment ${paymentHash} to finish`,
        read: () => rpcClient.call<RawPayment>("get_payment", { payment_hash: paymentHash }),
        isDone: (payment) => payment.status === "Success" || payment.status === "Failed",
        intervalMs: paymentPollIntervalMs,
        timeoutMs,
        signal,
      });
      if (finalPayment.status === "Failed") throw new PaymentFailedError(finalPayment.failed_error);
    },
  };
}
