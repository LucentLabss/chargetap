import type { ChargingMode, MerchantIdentity } from "../channel/types.ts";

export type SessionPhase = "preparing" | "awaiting-payment" | "idle";

export type ChannelPhase = "none" | "opening" | "ready" | "closing";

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

export type ChargingSessionView = {
  sessionId: string;
  beneficiaryUsername: string | null;
  mode: ChargingMode;
  assetId: string;
  phase: SessionPhase;
  paidUntilEpochMs: number | null;
  paidMinutes: number;
  totalCharged: string;
  stopped: boolean;
  channelPhase: ChannelPhase;
  channelSpendableBalance: string | null;
  pendingAction: WalletAction | null;
  failureMessage: string | null;
};

export type StartSessionRequest = {
  walletNodePublicKey: string;
  mode: ChargingMode;
  requestedMinutes: number;
  assetId: string;
  beneficiaryUsername?: string;
};

export type SponsoredSessionView = {
  sessionId: string;
  sponsorUsername: string | null;
  mode: ChargingMode;
  paidUntilEpochMs: number | null;
  stopped: boolean;
};

export type FriendSessionView = {
  sessionId: string;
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
  stopSession(sessionId: string): Promise<ChargingSessionView>;
};
