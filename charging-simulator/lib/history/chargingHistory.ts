export type ChargingHistoryStatus = "active" | "completed";

export type ChargingHistoryRecord = {
  sessionId: string;
  startedAtMs: number;
  mode: string;
  assetId: string;
  paidMinutes: number;
  totalCharged: string;
  status: ChargingHistoryStatus;
  fundingTransactionHash?: string;
};

export type ChargingUsageSummary = {
  sessionCount: number;
  totalMinutes: number;
  totalChargedByAssetId: Record<string, bigint>;
};

const CHARGING_HISTORY_STORAGE_KEY = "chargetap.charging-history.v1";
const MAX_STORED_RECORDS = 200;

export const EXPLORER_TRANSACTION_URL = "https://testnet.explorer.nervos.org/transaction/";

export type ChargingHistoryStorage = Pick<Storage, "getItem" | "setItem">;

export function readChargingHistory(storage: ChargingHistoryStorage): ChargingHistoryRecord[] {
  const stored = storage.getItem(CHARGING_HISTORY_STORAGE_KEY);
  const records = stored ? (JSON.parse(stored) as ChargingHistoryRecord[]) : [];
  return records.sort((earlier, later) => later.startedAtMs - earlier.startedAtMs);
}

export function upsertChargingHistoryRecord(storage: ChargingHistoryStorage, record: ChargingHistoryRecord): void {
  const others = readChargingHistory(storage).filter((existing) => existing.sessionId !== record.sessionId);
  storage.setItem(CHARGING_HISTORY_STORAGE_KEY, JSON.stringify([record, ...others].slice(0, MAX_STORED_RECORDS)));
}

export function summarizeChargingUsage(records: readonly ChargingHistoryRecord[]): ChargingUsageSummary {
  const totalChargedByAssetId: Record<string, bigint> = {};
  for (const record of records) {
    totalChargedByAssetId[record.assetId] = (totalChargedByAssetId[record.assetId] ?? 0n) + BigInt(record.totalCharged);
  }
  return {
    sessionCount: records.length,
    totalMinutes: records.reduce((total, record) => total + record.paidMinutes, 0),
    totalChargedByAssetId,
  };
}
