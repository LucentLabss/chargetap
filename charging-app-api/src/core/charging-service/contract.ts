import type { ChargingMode, MerchantIdentity } from "../fiber/types";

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
  mode: ChargingMode;
  assetId: string;
  phase: SessionPhase;
  paidUntilEpochMs: number | null;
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
};

export type ChargingServiceApi = {
  startSession(request: StartSessionRequest): Promise<ChargingSessionView>;
  readSession(sessionId: string): Promise<ChargingSessionView>;
  extendSession(sessionId: string): Promise<ChargingSessionView>;
  stopSession(sessionId: string): Promise<ChargingSessionView>;
};
