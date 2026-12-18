import { encodeAmountAsHex } from "./amounts.ts";
import type { FiberJsonRpcClient } from "./jsonRpcClient.ts";
import { pollUntil } from "./pollUntil.ts";
import type { RawNodeInfo, RawPayment, RawPeer } from "./rpcShapes.ts";
import type { WalletFiberGateway } from "./types.ts";

const PEER_HANDSHAKE_TIMEOUT_MS = 45_000;
const PEER_HANDSHAKE_RETRY_MS = 1_500;
const PEER_NOT_READY_PATTERN = /waiting for peer to send Init|feature not found/i;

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

    async readNodeProfile() {
      const nodeInfo = await createRpcClient().call<RawNodeInfo>("node_info");
      return { publicKey: nodeInfo.pubkey, fundingLockScript: nodeInfo.default_funding_lock_script };
    },

    async connectToMerchant({ publicKey, peerAddress }) {
      const rpcClient = createRpcClient();
      const { peers } = await rpcClient.call<{ peers: RawPeer[] }>("list_peers");
      if (peers.some((peer) => peer.pubkey === publicKey)) return;
      await rpcClient.call("connect_peer", { pubkey: publicKey, address: peerAddress, save: true });
    },

    async openChannel({ merchant, asset, fundingAmount }) {
      const rpcClient = createRpcClient();
      const deadline = Date.now() + PEER_HANDSHAKE_TIMEOUT_MS;
      for (;;) {
        try {
          await rpcClient.call("open_channel", {
            pubkey: merchant.publicKey,
            funding_amount: encodeAmountAsHex(fundingAmount),
            public: false,
            one_way: true,
            ...(asset.udtTypeScript ? { funding_udt_type_script: asset.udtTypeScript } : {}),
          });
          return;
        } catch (failure) {
          const message = failure instanceof Error ? failure.message : String(failure);
          if (!PEER_NOT_READY_PATTERN.test(message)) throw failure;
          if (Date.now() >= deadline) {
            throw new Error(
              "This device could not reach the merchant's Fiber node. The merchant address must be reachable from this device over a secure websocket (wss), not 127.0.0.1.",
            );
          }
          await new Promise((resolve) => setTimeout(resolve, PEER_HANDSHAKE_RETRY_MS));
        }
      }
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
