import type { ChargingMode, MerchantIdentity } from "../channel/types.ts";

export type SessionPhase = "preparing" | "awaiting-payment" | "idle";

export type ChannelPhase = "none" | "opening" | "ready" | "closing";
export type StopSessionReason = "battery-full";

export type WalletAction =
  | {
      actionId: string;
      type: "open-channel";
      merchant: MerchantIdentity;
      assetId: string;
      fundingAmount: string;
    }
  | {
      actionId: string;
      type: "pay-invoice";
      invoiceAddress: string;
    };

export type ChargingBoothView = {
  id: string;
  label: string;
  routed: boolean;
};

export type ChargingPaymentReceipt = {
  paymentHash: string;
  minutes: number;
  amount: string;
  settledAtEpochMs: number;
  settledAfterStop?: boolean;
};

export type ChargingSessionView = {
  sessionId: string;
  boothId: string;
  boothLabel: string;
  beneficiaryUsername: string | null;
  mode: ChargingMode;
  assetId: string;
  requestedMinutes?: number;
  phase: SessionPhase;
  paidUntilEpochMs: number | null;
  paidMinutes: number;
  totalCharged: string;
  stopped: boolean;
  channelPhase: ChannelPhase;
  channelSpendableBalance: string | null;
  pendingAction: WalletAction | null;
  failureMessage: string | null;
  payments: ChargingPaymentReceipt[];
};

export type StartSessionRequest = {
  walletNodePublicKey: string;
  mode: ChargingMode;
  requestedMinutes: number;
  batteryMinutes?: number;
  assetId: string;
  boothId?: string;
  beneficiaryUsername?: string;
};

export type SponsoredSessionView = {
  sessionId: string;
  boothId: string;
  boothLabel: string;
  sponsorUsername: string | null;
  mode: ChargingMode;
  requestedMinutes?: number;
  paidMinutes?: number;
  startedAtEpochMs?: number | null;
  paidUntilEpochMs: number | null;
  stopped: boolean;
};

export type FriendSessionView = {
  sessionId: string;
  boothId: string;
  boothLabel: string;
  beneficiaryUsername: string | null;
  assetId: string;
  mode: ChargingMode;
  paidMinutes: number;
  totalCharged: string;
  paidUntilEpochMs: number | null;
  stopped: boolean;
};

export type ChargingServiceApi = {
  startSession(request: StartSessionRequest): Promise<ChargingSessionView>;
  readSession(sessionId: string): Promise<ChargingSessionView>;
  extendSession(sessionId: string): Promise<ChargingSessionView>;
  stopSession(sessionId: string, reason?: StopSessionReason): Promise<ChargingSessionView>;
};
