"use client";

import { CKB_ASSET, findChargingAssetById, formatAssetAmount } from "@fiber/wallet";
import { formatDateTime, formatMinutes, MODE_LABELS } from "../../lib/format";
import { EXPLORER_TRANSACTION_URL, type ChargingHistoryRecord } from "../../lib/history/chargingHistory";

export function ChargingList({ records }: { records: ChargingHistoryRecord[] }) {
  return (
    <ul className="list">
      {records.map((record) => {
        const asset = findChargingAssetById(record.assetId) ?? CKB_ASSET;
        return (
          <li key={record.sessionId} className="list-item">
            <div>
              <div className="list-title">{MODE_LABELS[record.mode] ?? record.mode} · {formatMinutes(record.paidMinutes)}</div>
              <div className="list-meta">
                {formatDateTime(record.startedAtMs)}
                {record.fundingTransactionHash && (
                  <>
                    {" · "}
                    <a className="explorer-link" href={EXPLORER_TRANSACTION_URL + record.fundingTransactionHash} target="_blank" rel="noopener noreferrer">
                      View on explorer
                    </a>
                  </>
                )}
              </div>
            </div>
            <div className="list-amount">−{formatAssetAmount(BigInt(record.totalCharged), asset)}</div>
          </li>
        );
      })}
    </ul>
  );
}
