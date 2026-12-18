"use client";

import Link from "next/link";
import { ACCEPTED_CHARGING_ASSETS, CKB_ASSET, formatAssetAmount, formatAssetQuantity } from "@fiber/wallet";
import { Icon } from "../components/app-shell/Icon";
import { ChargingList } from "../components/history/ChargingList";
import { useFiberNode } from "../lib/fiber-node/FiberNodeProvider";
import { formatDateTime, formatMinutes } from "../lib/format";
import { useChargingHistory } from "../lib/useChargingHistory";

const RECENT_SESSION_COUNT = 3;

export default function Dashboard() {
  const { balances, state } = useFiberNode();
  const { records, usage } = useChargingHistory();
  const heroAsset = CKB_ASSET;
  const heroTotal = balances ? balances.availableByAssetId[heroAsset.id]! + balances.inChannelByAssetId[heroAsset.id]! : null;
  const otherFunds = balances
    ? ACCEPTED_CHARGING_ASSETS.filter((asset) => asset.id !== heroAsset.id)
        .map((asset) => ({ asset, total: balances.availableByAssetId[asset.id]! + balances.inChannelByAssetId[asset.id]! }))
        .filter(({ total }) => total > 0n)
    : [];

  return (
    <div className="stack">
      <div>
        <h1 className="sr-only">Charging</h1>
      </div>

      <section className="card hero" aria-label="Balance">
        <div className="card-header">
          <h2>Balance</h2>
          <span className="badge">Testnet</span>
        </div>
        <div className="balance-hero">
          <div>
            <span className="balance-amount" data-testid="balance-total">
              {heroTotal === null ? "—" : formatAssetQuantity(heroTotal, heroAsset)}
            </span>
            <span className="balance-unit">{heroAsset.displayName}</span>
          </div>
          {balances && (
            <p className="caption">
              {formatAssetAmount(balances.availableByAssetId[heroAsset.id]!, heroAsset)} available
              {balances.inChannelByAssetId[heroAsset.id]! > 0n &&
                ` · ${formatAssetAmount(balances.inChannelByAssetId[heroAsset.id]!, heroAsset)} in an open channel`}
              {otherFunds.map(({ asset, total }) => ` · ${formatAssetAmount(total, asset)}`)}
            </p>
          )}
          {!balances && state.phase === "starting" && <p className="caption">Starting your wallet…</p>}
          {state.phase === "failed" && <p className="caption" role="alert">{state.message}</p>}
        </div>
        <div className="actions">
          <Link href="/charge" className="button primary">Start charging</Link>
          <Link href="/wallet" className="button secondary">Add funds</Link>
          <Link href="/charge/friend" className="button secondary">Pay for a friend</Link>
        </div>
      </section>

      <section className="card clip" aria-label="Usage">
        <div className="card-header"><h2>Usage</h2></div>
        <div className="usage-scroller" role="list">
          <div className="stat" role="listitem">
            <span className="stat-icon"><Icon name="bolt" size={16} /></span>
            <span className="tile-label">Sessions</span>
            <span className="stat-value">{usage.sessionCount}</span>
          </div>
          <div className="stat" role="listitem">
            <span className="stat-icon"><Icon name="clock" size={16} /></span>
            <span className="tile-label">Time charged</span>
            <span className="stat-value">{formatMinutes(usage.totalMinutes)}</span>
          </div>
          <div className="stat" role="listitem">
            <span className="stat-icon"><Icon name="wallet" size={16} /></span>
            <span className="tile-label">Spent</span>
            <span className="stat-value">
              {formatAssetQuantity(usage.totalChargedByAssetId[CKB_ASSET.id] ?? 0n, CKB_ASSET)} <small>{CKB_ASSET.displayName}</small>
            </span>
          </div>
          <div className="stat" role="listitem">
            <span className="stat-icon"><Icon name="reset" size={16} /></span>
            <span className="tile-label">Last session</span>
            <span className="stat-value">{records[0] ? formatDateTime(records[0].startedAtMs) : "—"}</span>
          </div>
        </div>
      </section>

      <section className="card paper" aria-label="Recent charging">
        <div className="card-header"><h2>Recent charging</h2></div>
        {records.length === 0 ? (
          <p className="empty">No charging sessions yet. Your sessions will appear here.</p>
        ) : (
          <>
            <ChargingList records={records.slice(0, RECENT_SESSION_COUNT)} />
            <Link href="/charge/history" className="see-all">See all<Icon name="chevron" size={16} /></Link>
          </>
        )}
      </section>
    </div>
  );
}
