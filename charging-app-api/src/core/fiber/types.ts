export type ChargingMode = "fixed-time" | "continuous" | "tap-to-extend";

export type ScriptDescriptor = {
  code_hash: string;
  hash_type: string;
  args: string;
};

export type ChargingAsset = {
  id: string;
  displayName: string;
  decimals: number;
  pricePerMinute: bigint;
  channelReserve: bigint;
  minimumChannelFunding: bigint;
  udtTypeScript: ScriptDescriptor | null;
};

export type ChargingQuote = {
  asset: ChargingAsset;
  mode: ChargingMode;
  requestedMinutes: number;
  initialCharge: bigint;
  channelFundingAmount: bigint;
};

export type MerchantIdentity = {
  publicKey: string;
  peerAddress: string;
};

export type PaymentChannelState = "opening" | "ready" | "closing";

export type PaymentChannel = {
  channelId: string;
  counterpartyPublicKey: string;
  assetId: string;
  state: PaymentChannelState;
  spendableBalance: bigint;
};

export type InvoiceRequest = {
  amount: bigint;
  asset: ChargingAsset;
  description: string;
  expirySeconds: number;
};

export type IssuedInvoice = {
  invoiceAddress: string;
  paymentHash: string;
};

export type InvoiceStatus = "open" | "received" | "paid" | "cancelled" | "expired";

export type OpenChannelRequest = {
  merchant: MerchantIdentity;
  asset: ChargingAsset;
  fundingAmount: bigint;
};

export type WaitOptions = {
  timeoutMs: number;
  signal?: AbortSignal;
};

export type MerchantFiberGateway = {
  readIdentity(): Promise<MerchantIdentity>;
  createInvoice(request: InvoiceRequest): Promise<IssuedInvoice>;
  readInvoiceStatus(paymentHash: string): Promise<InvoiceStatus>;
  readChannelWithPeer(peerPublicKey: string, asset: ChargingAsset): Promise<PaymentChannel | null>;
  closeChannelCooperatively(channelId: string): Promise<void>;
};

export type WalletFiberGateway = {
  readNodePublicKey(): Promise<string>;
  connectToMerchant(merchant: MerchantIdentity): Promise<void>;
  openChannel(request: OpenChannelRequest): Promise<void>;
  payInvoice(invoiceAddress: string, options: WaitOptions): Promise<void>;
};

export type Wallet = {
  id: string;
  accountId: string;
  nodeRpcUrl: string | null;
  balances: Record<string, string>;
};

export type WalletRepository = {
  loadOrCreateWalletForAccount(accountId: string): Wallet;
  saveWallet(wallet: Wallet): void;
};
