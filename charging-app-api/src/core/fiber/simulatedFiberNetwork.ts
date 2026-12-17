import { PaymentFailedError } from "./walletNodeGateway";
import { readWalletBalance, withAdjustedWalletBalance } from "./walletBalances";
import type {
  ChargingAsset,
  InvoiceStatus,
  MerchantFiberGateway,
  MerchantIdentity,
  PaymentChannel,
  WalletFiberGateway,
  WalletRepository,
} from "./types";

export const SIMULATED_WALLET_NODE_PUBLIC_KEY = `02${"ab".repeat(32)}`;

export const SIMULATED_MERCHANT_IDENTITY: MerchantIdentity = {
  publicKey: `03${"cd".repeat(32)}`,
  peerAddress: "/ip4/127.0.0.1/tcp/8228/p2p/QmSimulatedMerchantNode",
};

type SimulatedChannel = {
  channelId: string;
  asset: ChargingAsset;
  state: "ready" | "closed";
  spendableBalance: bigint;
  reservedBalance: bigint;
};

type SimulatedInvoice = {
  invoiceAddress: string;
  amount: bigint;
  asset: ChargingAsset;
  status: InvoiceStatus;
};

export type SimulatedFiberNetwork = {
  merchantGateway: MerchantFiberGateway;
  walletGateway: WalletFiberGateway;
  readWalletBalances(assets: readonly ChargingAsset[]): Record<string, bigint>;
};

export function createSimulatedFiberNetwork(options: {
  accountId: string;
  walletRepository: WalletRepository;
  settlementDelayMs: number;
  onWalletBalanceChanged?: () => void;
}): SimulatedFiberNetwork {
  const { accountId, walletRepository, settlementDelayMs, onWalletBalanceChanged } = options;
  const channelsById = new Map<string, SimulatedChannel>();
  const invoicesByPaymentHash = new Map<string, SimulatedInvoice>();
  let issuedChannelCount = 0;
  let issuedInvoiceCount = 0;

  function adjustWalletBalance(assetId: string, change: bigint) {
    const wallet = walletRepository.loadOrCreateWalletForAccount(accountId);
    walletRepository.saveWallet(withAdjustedWalletBalance(wallet, assetId, change));
    onWalletBalanceChanged?.();
  }

  function findInvoiceByAddress(invoiceAddress: string): SimulatedInvoice {
    const invoice = [...invoicesByPaymentHash.values()].find((candidate) => candidate.invoiceAddress === invoiceAddress);
    if (!invoice) throw new PaymentFailedError("no route to an unknown invoice");
    return invoice;
  }

  function readInvoice(paymentHash: string): SimulatedInvoice {
    const invoice = invoicesByPaymentHash.get(paymentHash);
    if (!invoice) throw new Error(`Unknown invoice ${paymentHash}`);
    return invoice;
  }

  const merchantGateway: MerchantFiberGateway = {
    async readIdentity() {
      return SIMULATED_MERCHANT_IDENTITY;
    },

    async createInvoice({ amount, asset }) {
      issuedInvoiceCount += 1;
      const paymentHash = `0x${issuedInvoiceCount.toString(16).padStart(64, "0")}`;
      const invoiceAddress = `fibt-simulated-${paymentHash}`;
      invoicesByPaymentHash.set(paymentHash, {
        invoiceAddress,
        amount,
        asset,
        status: "open",
      });
      return { invoiceAddress, paymentHash };
    },

    async readInvoiceStatus(paymentHash) {
      return readInvoice(paymentHash).status;
    },

    async readChannelWithPeer(peerPublicKey, asset): Promise<PaymentChannel | null> {
      const channel = [...channelsById.values()].reverse().find(
        (candidate) => candidate.asset.id === asset.id && candidate.state !== "closed",
      );
      if (!channel) return null;
      return {
        channelId: channel.channelId,
        counterpartyPublicKey: peerPublicKey,
        assetId: asset.id,
        state: "ready",
        spendableBalance: channel.spendableBalance,
      };
    },

    async closeChannelCooperatively(channelId) {
      const channel = channelsById.get(channelId);
      if (!channel || channel.state === "closed") return;
      channel.state = "closed";
      adjustWalletBalance(channel.asset.id, channel.spendableBalance + channel.reservedBalance);
    },
  };

  const walletGateway: WalletFiberGateway = {
    async readNodePublicKey() {
      return SIMULATED_WALLET_NODE_PUBLIC_KEY;
    },

    async connectToMerchant() {},

    async openChannel({ asset, fundingAmount }) {
      adjustWalletBalance(asset.id, -fundingAmount);
      issuedChannelCount += 1;
      const channelId = `0x${issuedChannelCount.toString(16).padStart(64, "0")}`;
      channelsById.set(channelId, {
        channelId,
        asset,
        state: "ready",
        spendableBalance: fundingAmount - asset.channelReserve,
        reservedBalance: asset.channelReserve,
      });
    },

    async payInvoice(invoiceAddress) {
      const invoice = findInvoiceByAddress(invoiceAddress);
      const channel = [...channelsById.values()].find(
        (candidate) => candidate.asset.id === invoice.asset.id && candidate.state === "ready",
      );
      if (!channel || channel.spendableBalance < invoice.amount) {
        throw new PaymentFailedError("channel balance is too low for this invoice");
      }
      await new Promise<void>((resolve) => setTimeout(resolve, settlementDelayMs));
      channel.spendableBalance -= invoice.amount;
      invoice.status = "paid";
    },
  };

  return {
    merchantGateway,
    walletGateway,
    readWalletBalances(assets) {
      const wallet = walletRepository.loadOrCreateWalletForAccount(accountId);
      return Object.fromEntries(assets.map((asset) => [asset.id, readWalletBalance(wallet, asset.id)]));
    },
  };
}
