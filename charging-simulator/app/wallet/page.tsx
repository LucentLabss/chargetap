"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ACCEPTED_CHARGING_ASSETS, findChargingAssetById, formatAssetAmount, formatAssetQuantity } from "@fiber/wallet";
import { Icon } from "../../components/app-shell/Icon";
import { FundingList } from "../../components/history/FundingList";
import { useFiberNode } from "../../lib/fiber-node/FiberNodeProvider";
import { useFundingHistory } from "../../lib/useFundingHistory";

const TESTNET_FAUCET_URL = "https://faucet.nervos.org/";

function FundingNotice() {
  const parameters = useSearchParams();
  const assetId = parameters.get("asset");
  const shortfall = parameters.get("shortfall");
  const asset = assetId ? findChargingAssetById(assetId) : null;
  if (!asset || !shortfall || !/^\d+$/.test(shortfall)) return null;
  return (
    <p className="notice" role="alert" data-testid="funding-notice">
      You need {formatAssetAmount(BigInt(shortfall), asset)} more to start that charging session. Add funds below, then try again.
    </p>
  );
}

function DepositCard() {
  const { state, refreshBalances } = useFiberNode();
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  if (state.phase !== "ready") return null;
  const depositAddress = state.depositAddress;

  async function copyAddress() {
    await navigator.clipboard.writeText(depositAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function refresh() {
    setRefreshing(true);
    await refreshBalances().catch(() => undefined);
    setRefreshing(false);
  }

  return (
    <section className="card" aria-label="Add funds">
      <div className="card-header"><h2>Add funds</h2></div>
      <p className="caption">Send testnet CKB or an accepted token to this address. It belongs to the wallet node running in this browser.</p>
      <p className="address" data-testid="deposit-address" style={{ marginTop: 16 }}>{depositAddress}</p>
      <div className="actions" style={{ marginTop: 14 }}>
        <button type="button" className="secondary" onClick={() => void copyAddress()}>
          <Icon name="copy" size={16} />{copied ? "Copied" : "Copy address"}
        </button>
        <button type="button" className="secondary" disabled={refreshing} onClick={() => void refresh()}>Refresh balance</button>
        <a className="button secondary" href={TESTNET_FAUCET_URL} target="_blank" rel="noreferrer">Get testnet CKB</a>
      </div>
    </section>
  );
}

function BalancesCard() {
  const { balances } = useFiberNode();
  return (
    <section className="card" aria-label="Balances">
      <div className="card-header"><h2>Balances</h2><span className="badge">Testnet</span></div>
      <div className="asset-grid">
        {ACCEPTED_CHARGING_ASSETS.map((asset) => {
          const available = balances?.availableByAssetId[asset.id];
          const inChannel = balances?.inChannelByAssetId[asset.id] ?? 0n;
          return (
            <div key={asset.id} className="asset" role="group" aria-label={`${asset.displayName} wallet`}>
              <span className="asset-name">{asset.displayName}</span>
              <span className="asset-balance">{available === undefined ? "—" : formatAssetQuantity(available, asset)}</span>
              {inChannel > 0n && <span className="asset-detail">{formatAssetAmount(inChannel, asset)} in an open channel</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

const RECENT_FUNDING_COUNT = 3;

function FundingHistoryCard() {
  const { history } = useFundingHistory();
  return (
    <section className="card paper" aria-label="Funding history">
      <div className="card-header"><h2>Funding history</h2></div>
      {history.phase === "loading" && <p className="empty">Loading…</p>}
      {history.phase === "failed" && <p className="empty">{history.message}</p>}
      {history.phase === "loaded" && history.entries.length === 0 && <p className="empty">No deposits yet.</p>}
      {history.phase === "loaded" && history.entries.length > 0 && (
        <>
          <FundingList entries={history.entries.slice(0, RECENT_FUNDING_COUNT)} />
          <Link href="/wallet/history" className="see-all">See all<Icon name="chevron" size={16} /></Link>
        </>
      )}
    </section>
  );
}

export default function Wallet() {
  const { state } = useFiberNode();
  return (
    <div className="stack">
      <div>
        <h1 className="sr-only">Wallet</h1>
      </div>
      <Suspense fallback={null}><FundingNotice /></Suspense>
      {state.phase === "failed" && <p className="notice" role="alert">{state.message}</p>}
      {state.phase === "starting" && <p className="notice">Starting your wallet node. This can take a moment the first time.</p>}
      <BalancesCard />
      <DepositCard />
      <FundingHistoryCard />
    </div>
  );
}
