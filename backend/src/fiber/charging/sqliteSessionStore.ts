/**
 * SQLite-backed SessionStore persisting /api/charging sessions and bigint balances across server restarts.
 */
import type { DatabaseSync } from "node:sqlite";
import { findChargingAssetById } from "../channel/assets.ts";
import type {
  ChargingAsset,
  ChargingMode,
  PaymentChannel,
  PaymentChannelState,
} from "../channel/types.ts";
import type { ChargingPaymentReceipt, WalletAction } from "./contract.ts";
import type { PendingCharge, SessionRecord, SessionStore } from "./sessionStore.ts";

type SerializedAsset = {
  id: string;
  displayName: string;
  decimals: number;
  pricePerMinute: string;
  channelReserve: string;
  minimumChannelFunding: string;
  udtTypeScript: ChargingAsset["udtTypeScript"];
};

type SerializedSession = {
  sessionId: string;
  boothId?: string;
  accountId: string;
  beneficiaryAccountId: string | null;
  walletNodePublicKey: string;
  mode: ChargingMode;
  asset: SerializedAsset;
  quote: {
    mode: ChargingMode;
    requestedMinutes: number;
    initialCharge: string;
    channelFundingAmount: string;
  };
  batteryMinutes?: number;
  paidUntilEpochMs: number | null;
  paidMinutes: number;
  totalCharged: string;
  stopped: boolean;
  queuedMinutes: number;
  pendingCharge: {
    minutes: number;
    amount: string;
    paymentHash: string;
    invoiceAddress: string;
  } | null;
  channel: {
    channelId: string;
    counterpartyPublicKey: string;
    assetId: string;
    state: PaymentChannelState;
    spendableBalance: string;
  } | null;
  channelOpenRequestedAtEpochMs: number | null;
  pendingAction: WalletAction | null;
  failureMessage: string | null;
  payments?: ChargingPaymentReceipt[];
};

function serializeAsset(asset: ChargingAsset): SerializedAsset {
  return {
    id: asset.id,
    displayName: asset.displayName,
    decimals: asset.decimals,
    pricePerMinute: asset.pricePerMinute.toString(),
    channelReserve: asset.channelReserve.toString(),
    minimumChannelFunding: asset.minimumChannelFunding.toString(),
    udtTypeScript: asset.udtTypeScript,
  };
}

function deserializeAsset(raw: SerializedAsset): ChargingAsset {
  const known = findChargingAssetById(raw.id);
  if (known) return known;
  return {
    id: raw.id,
    displayName: raw.displayName,
    decimals: raw.decimals,
    pricePerMinute: BigInt(raw.pricePerMinute),
    channelReserve: BigInt(raw.channelReserve),
    minimumChannelFunding: BigInt(raw.minimumChannelFunding),
    udtTypeScript: raw.udtTypeScript,
  };
}

function serializeRecord(record: SessionRecord): string {
  const payload: SerializedSession = {
    sessionId: record.sessionId,
    boothId: record.boothId,
    accountId: record.accountId,
    beneficiaryAccountId: record.beneficiaryAccountId,
    walletNodePublicKey: record.walletNodePublicKey,
    mode: record.mode,
    asset: serializeAsset(record.asset),
    quote: {
      mode: record.quote.mode,
      requestedMinutes: record.quote.requestedMinutes,
      initialCharge: record.quote.initialCharge.toString(),
      channelFundingAmount: record.quote.channelFundingAmount.toString(),
    },
    batteryMinutes: record.batteryMinutes,
    paidUntilEpochMs: record.paidUntilEpochMs,
    paidMinutes: record.paidMinutes,
    totalCharged: record.totalCharged.toString(),
    stopped: record.stopped,
    queuedMinutes: record.queuedMinutes,
    pendingCharge: record.pendingCharge
      ? {
          minutes: record.pendingCharge.minutes,
          amount: record.pendingCharge.amount.toString(),
          paymentHash: record.pendingCharge.paymentHash,
          invoiceAddress: record.pendingCharge.invoiceAddress,
        }
      : null,
    channel: record.channel
      ? {
          channelId: record.channel.channelId,
          counterpartyPublicKey: record.channel.counterpartyPublicKey,
          assetId: record.channel.assetId,
          state: record.channel.state,
          spendableBalance: record.channel.spendableBalance.toString(),
        }
      : null,
    channelOpenRequestedAtEpochMs: record.channelOpenRequestedAtEpochMs,
    pendingAction: record.pendingAction,
    failureMessage: record.failureMessage,
    payments: record.payments,
  };
  return JSON.stringify(payload);
}

function deserializeRecord(jsonText: string): SessionRecord {
  const raw = JSON.parse(jsonText) as SerializedSession;
  const asset = deserializeAsset(raw.asset);
  const pendingCharge: PendingCharge | null = raw.pendingCharge
    ? {
        minutes: raw.pendingCharge.minutes,
        amount: BigInt(raw.pendingCharge.amount),
        paymentHash: raw.pendingCharge.paymentHash,
        invoiceAddress: raw.pendingCharge.invoiceAddress,
      }
    : null;
  const channel: PaymentChannel | null = raw.channel
    ? {
        channelId: raw.channel.channelId,
        counterpartyPublicKey: raw.channel.counterpartyPublicKey,
        assetId: raw.channel.assetId,
        state: raw.channel.state,
        spendableBalance: BigInt(raw.channel.spendableBalance),
      }
    : null;

  return {
    sessionId: raw.sessionId,
    boothId: raw.boothId ?? "booth-a",
    accountId: raw.accountId,
    beneficiaryAccountId: raw.beneficiaryAccountId,
    walletNodePublicKey: raw.walletNodePublicKey,
    mode: raw.mode,
    asset,
    quote: {
      asset,
      mode: raw.quote.mode,
      requestedMinutes: raw.quote.requestedMinutes,
      initialCharge: BigInt(raw.quote.initialCharge),
      channelFundingAmount: BigInt(raw.quote.channelFundingAmount),
    },
    batteryMinutes: raw.batteryMinutes,
    paidUntilEpochMs: raw.paidUntilEpochMs,
    paidMinutes: raw.paidMinutes,
    totalCharged: BigInt(raw.totalCharged),
    stopped: raw.stopped,
    queuedMinutes: raw.queuedMinutes,
    pendingCharge,
    channel,
    channelOpenRequestedAtEpochMs: raw.channelOpenRequestedAtEpochMs,
    pendingAction: raw.pendingAction,
    failureMessage: raw.failureMessage,
    payments: Array.isArray(raw.payments) ? raw.payments : [],
  };
}

export function createSqliteSessionStore(db: DatabaseSync): SessionStore {
  db.exec(`
    CREATE TABLE IF NOT EXISTS charging_sessions (
      session_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      beneficiary_account_id TEXT,
      wallet_node_public_key TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_charging_sessions_account
      ON charging_sessions(account_id);

    CREATE INDEX IF NOT EXISTS idx_charging_sessions_beneficiary
      ON charging_sessions(beneficiary_account_id);
  `);

  const readStmt = db.prepare("SELECT payload_json FROM charging_sessions WHERE session_id = ?");
  const upsertStmt = db.prepare(`
    INSERT INTO charging_sessions (
      session_id, account_id, beneficiary_account_id,
      wallet_node_public_key, payload_json, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      account_id = excluded.account_id,
      beneficiary_account_id = excluded.beneficiary_account_id,
      wallet_node_public_key = excluded.wallet_node_public_key,
      payload_json = excluded.payload_json,
      updated_at_ms = excluded.updated_at_ms
  `);
  const sponsorStmt = db.prepare(
    "SELECT payload_json FROM charging_sessions WHERE account_id = ? AND beneficiary_account_id IS NOT NULL",
  );
  const beneficiaryStmt = db.prepare(
    "SELECT payload_json FROM charging_sessions WHERE beneficiary_account_id = ?",
  );
  const allStmt = db.prepare("SELECT payload_json FROM charging_sessions");

  return {
    async read(sessionId) {
      const row = readStmt.get(sessionId) as { payload_json?: string } | undefined;
      return row?.payload_json ? deserializeRecord(row.payload_json) : undefined;
    },
    async write(record) {
      upsertStmt.run(
        record.sessionId,
        record.accountId,
        record.beneficiaryAccountId,
        record.walletNodePublicKey,
        serializeRecord(record),
        Date.now(),
      );
    },
    async listBySponsor(accountId) {
      const rows = sponsorStmt.all(accountId) as Array<{ payload_json: string }>;
      return rows.map((row) => deserializeRecord(row.payload_json));
    },
    async listByBeneficiary(accountId) {
      const rows = beneficiaryStmt.all(accountId) as Array<{ payload_json: string }>;
      return rows.map((row) => deserializeRecord(row.payload_json));
    },
    async listAll() {
      const rows = allStmt.all() as Array<{ payload_json: string }>;
      return rows.map((row) => deserializeRecord(row.payload_json));
    },
  };
}
