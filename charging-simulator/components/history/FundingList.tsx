"use client";

import { findChargingAssetById, formatAssetAmount, type FundingHistoryEntry } from "@fiber/wallet";
import { formatDateTime } from "../../lib/format";

const TESTNET_EXPLORER_TRANSACTION_URL = "https://testnet.explorer.nervos.org/transaction/";

export function FundingList({ entries }: { entries: FundingHistoryEntry[] }) {
  return (
    <ul className="list">
      {entries.map((entry) => {
        const asset = findChargingAssetById(entry.assetId)!;
        return (
          <li key={`${entry.transactionHash}-${entry.assetId}`} className="list-item">
            <div>
              <div className="list-title">{entry.kind === "deposit" ? "Deposit" : "Channel refund"}</div>
              <div className="list-meta">
                {entry.timestampMs === null ? "Pending" : formatDateTime(entry.timestampMs)} ·{" "}
                <a href={`${TESTNET_EXPLORER_TRANSACTION_URL}${entry.transactionHash}`} target="_blank" rel="noreferrer">
                  {entry.transactionHash.slice(0, 10)}…
                </a>
              </div>
            </div>
            <div className="list-amount" data-direction="in">+{formatAssetAmount(entry.amount, asset)}</div>
          </li>
        );
      })}
    </ul>
  );
}
