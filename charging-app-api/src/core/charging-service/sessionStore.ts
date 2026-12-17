import type { WalletAction } from "./contract";
import type { ChargingAsset, ChargingMode, ChargingQuote, PaymentChannel } from "../fiber/types";

export type PendingCharge = {
  minutes: number;
  amount: bigint;
  paymentHash: string;
  invoiceAddress: string;
};

export type SessionRecord = {
  sessionId: string;
  accountId: string;
  walletNodePublicKey: string;
  mode: ChargingMode;
  asset: ChargingAsset;
  quote: ChargingQuote;
  paidUntilEpochMs: number | null;
  stopped: boolean;
  queuedMinutes: number;
  pendingCharge: PendingCharge | null;
  channel: PaymentChannel | null;
  channelOpenRequestedAtEpochMs: number | null;
  pendingAction: WalletAction | null;
  failureMessage: string | null;
};

export type SessionStore = {
  read(sessionId: string): Promise<SessionRecord | undefined>;
  write(record: SessionRecord): Promise<void>;
};

export function createInMemorySessionStore(): SessionStore {
  const recordsBySessionId = new Map<string, SessionRecord>();
  return {
    async read(sessionId) {
      const record = recordsBySessionId.get(sessionId);
      return record ? structuredClone(record) : undefined;
    },
    async write(record) {
      recordsBySessionId.set(record.sessionId, structuredClone(record));
    },
  };
}
