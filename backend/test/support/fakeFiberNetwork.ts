import type {
  ChargingAsset,
  InvoiceStatus,
  MerchantFiberGateway,
  MerchantIdentity,
  PaymentChannel,
  WalletFiberGateway,
} from "../../src/fiber/channel/types.ts";
import { PaymentFailedError } from "../../src/fiber/channel/walletNodeGateway.ts";

export const FAKE_WALLET_NODE_PUBLIC_KEY = `02${"ab".repeat(32)}`;

const FAKE_FUNDING_LOCK_SCRIPT = {
  code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
  hash_type: "type",
  args: "0xb39bbc0b3673c7d36450bc14cfcdad2d559c6c64",
};

export const FAKE_MERCHANT_IDENTITY: MerchantIdentity = {
  publicKey: `03${"cd".repeat(32)}`,
  peerAddress: "/ip4/127.0.0.1/tcp/8228/p2p/QmFakeMerchantNode",
};

type FakeChannel = {
  channelId: string;
  asset: ChargingAsset;
  state: "ready" | "closed";
  spendableBalance: bigint;
  reservedBalance: bigint;
};

type FakeInvoice = {
  invoiceAddress: string;
  amount: bigint;
  asset: ChargingAsset;
  status: InvoiceStatus;
};

export type FakeFiberNetwork = {
  merchantGateway: MerchantFiberGateway;
  walletGateway: WalletFiberGateway;
  readWalletBalance(assetId: string): bigint;
};

export function createFakeFiberNetwork(initialWalletBalances: Record<string, bigint>): FakeFiberNetwork {
  const walletBalances = new Map(Object.entries(initialWalletBalances));
  const channelsById = new Map<string, FakeChannel>();
  const invoicesByPaymentHash = new Map<string, FakeInvoice>();
  let issuedChannelCount = 0;
  let issuedInvoiceCount = 0;

  function readWalletBalance(assetId: string): bigint {
    return walletBalances.get(assetId) ?? 0n;
  }

  function adjustWalletBalance(assetId: string, change: bigint): void {
    const adjustedBalance = readWalletBalance(assetId) + change;
    if (adjustedBalance < 0n) throw new PaymentFailedError("the wallet node has insufficient funds");
    walletBalances.set(assetId, adjustedBalance);
  }

  function findInvoiceByAddress(invoiceAddress: string): FakeInvoice {
    const invoice = [...invoicesByPaymentHash.values()].find((candidate) => candidate.invoiceAddress === invoiceAddress);
    if (!invoice) throw new PaymentFailedError("no route to an unknown invoice");
    return invoice;
  }

  const merchantGateway: MerchantFiberGateway = {
    async readIdentity() {
      return FAKE_MERCHANT_IDENTITY;
    },

    async createInvoice({ amount, asset }) {
      issuedInvoiceCount += 1;
      const paymentHash = `0x${issuedInvoiceCount.toString(16).padStart(64, "0")}`;
      const invoiceAddress = `fibt-fake-${paymentHash}`;
      invoicesByPaymentHash.set(paymentHash, { invoiceAddress, amount, asset, status: "open" });
      return { invoiceAddress, paymentHash };
    },

    async readInvoiceStatus(paymentHash) {
      const invoice = invoicesByPaymentHash.get(paymentHash);
      if (!invoice) throw new Error(`Unknown invoice ${paymentHash}`);
      return invoice.status;
    },

    async readChannelWithPeer(peerPublicKey, asset): Promise<PaymentChannel | null> {
      const channel = [...channelsById.values()]
        .reverse()
        .find((candidate) => candidate.asset.id === asset.id && candidate.state !== "closed");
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
      return FAKE_WALLET_NODE_PUBLIC_KEY;
    },

    async readNodeProfile() {
      return { publicKey: FAKE_WALLET_NODE_PUBLIC_KEY, fundingLockScript: FAKE_FUNDING_LOCK_SCRIPT };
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
      channel.spendableBalance -= invoice.amount;
      invoice.status = "paid";
    },
  };

  return { merchantGateway, walletGateway, readWalletBalance };
}
