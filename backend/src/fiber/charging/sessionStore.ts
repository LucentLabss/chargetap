import type { ChargingPaymentReceipt, WalletAction } from "./contract.ts";
import type { ChargingAsset, ChargingMode, ChargingQuote, PaymentChannel } from "../channel/types.ts";

export type PendingCharge = {
  minutes: number;
  amount: bigint;
  paymentHash: string;
  invoiceAddress: string;
};

export type SessionRecord = {
  sessionId: string;
  boothId: string;
  accountId: string;
  beneficiaryAccountId: string | null;
  walletNodePublicKey: string;
  mode: ChargingMode;
  asset: ChargingAsset;
  quote: ChargingQuote;
  batteryMinutes?: number;
  paidUntilEpochMs: number | null;
  paidMinutes: number;
  totalCharged: bigint;
  stopped: boolean;
  queuedMinutes: number;
  pendingCharge: PendingCharge | null;
  channel: PaymentChannel | null;
  channelOpenRequestedAtEpochMs: number | null;
  pendingAction: WalletAction | null;
  failureMessage: string | null;
  payments: ChargingPaymentReceipt[];
};

export type SessionStore = {
  read(sessionId: string): Promise<SessionRecord | undefined>;
  write(record: SessionRecord): Promise<void>;
  listByBeneficiary(accountId: string): Promise<SessionRecord[]>;
  listBySponsor(accountId: string): Promise<SessionRecord[]>;
  listAll(): Promise<SessionRecord[]>;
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
    async listBySponsor(accountId) {
      return [...recordsBySessionId.values()]
        .filter((record) => record.accountId === accountId && record.beneficiaryAccountId !== null)
        .map((record) => structuredClone(record));
    },
    async listByBeneficiary(accountId) {
      return [...recordsBySessionId.values()]
        .filter((record) => record.beneficiaryAccountId === accountId)
        .map((record) => structuredClone(record));
    },
    async listAll() {
      return [...recordsBySessionId.values()].map((record) => structuredClone(record));
    },
  };
}
