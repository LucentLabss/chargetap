"use client";

import { useRef, useState } from "react";
import { ChargingPort, type ChargingMode, type ChargingPortHandle } from "../components/charging-port/ChargingPort";
import { WalletPanel } from "../components/wallet-panel/WalletPanel";
import {
  ACCEPTED_CHARGING_ASSETS,
  CKB_ASSET,
  findChargingAssetById,
  formatAssetAmount,
  quoteChargingSession,
  type ChannelPhase,
} from "charging-app-api/core";
import { useChargingSession } from "../lib/wallet-session/useChargingSession";

const PREVIEW_ACCOUNT_ID = "preview-account";

const FUNDING_PRESETS: Record<string, readonly number[]> = {
  ckb: [100, 500],
  rusd: [10, 50],
};

const CHANNEL_PHASE_LABELS: Record<ChannelPhase, string> = {
  none: "No channel open",
  opening: "Opening",
  ready: "Open",
  closing: "Closing",
};

const modes: { value: ChargingMode; label: string }[] = [
  { value: "fixed-time", label: "Fixed-time" },
  { value: "continuous", label: "Continuous" },
  { value: "tap-to-extend", label: "Tap-to-extend" },
];

const paths = {
  bolt: "M14 2 3 14h8l-1 8 11-12h-8z",
  reset: "M3 11a9 9 0 1 1 2 7M3 4v7h7",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  skip: "M4 5v14l11-7zM19 5v14",
  code: "m7 6-6 6 6 6m10-12 6 6-6 6M14 4l-4 16",
};

function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      fill={name === "bolt" ? "currentColor" : "none"}>
      <path d={paths[name]} />
    </svg>
  );
}

export default function Preview() {
  const port = useRef<ChargingPortHandle>(null);
  const {
    snapshot, walletBalances, walletNode, integrationMode, canExpirePaidTimeNow, actions, walletActions,
  } = useChargingSession(PREVIEW_ACCOUNT_ID);
  const [session, setSession] = useState(0);
  const [mode, setMode] = useState<ChargingMode>("tap-to-extend");
  const [minutes, setMinutes] = useState(1);
  const [assetId, setAssetId] = useState(CKB_ASSET.id);

  const asset = findChargingAssetById(assetId) ?? CKB_ASSET;
  const quote = quoteChargingSession({ asset, mode, requestedMinutes: minutes });
  const { paidUntilEpochMs: paidUntil, paymentPending: pending, stopped, paidTimeExpired: expired } = snapshot;
  const active = paidUntil !== null && !expired;
  const sessionInProgress = active || pending;
  const walletBalance = walletBalances?.[asset.id];
  const channelCoversCharge = snapshot.channelPhase === "ready"
    && (snapshot.channelSpendableBalance ?? 0n) >= quote.initialCharge;
  const refundableChannelFunds = snapshot.channelPhase === "ready"
    ? (snapshot.channelSpendableBalance ?? 0n) + asset.channelReserve : 0n;
  const canAffordSession = walletBalance === undefined || channelCoversCharge
    || walletBalance + refundableChannelFunds >= quote.channelFundingAmount;

  function reset() {
    actions.reset();
    setMinutes(1);
    setMode("tap-to-extend");
    setAssetId(CKB_ASSET.id);
    setSession((id) => id + 1);
  }

  const status = pending ? "Payment pending" : expired ? "Time expired" :
    stopped ? "Stopped · using paid time" : active ? "Payment settled" : "Awaiting payment";

  return (
    <>
      <header className="masthead">
        <div className="wrap">
          <div className="brand"><span><Icon name="bolt" /></span>ChargeTap</div>
          <span className="previewLabel"><Icon name="code" />Local preview</span>
        </div>
      </header>
      <main className="wrap">
        <h1>Charging session</h1>
        <p>{integrationMode === "simulated"
          ? "Try the simulator with a simulated Fiber network. No real payments are sent."
          : "Charging is paid through a Fiber payment channel with the merchant node."}</p>
        <WalletPanel
          accountLabel={PREVIEW_ACCOUNT_ID}
          integrationMode={integrationMode}
          assets={ACCEPTED_CHARGING_ASSETS}
          balances={walletBalances}
          fundingPresets={FUNDING_PRESETS}
          onFund={walletActions.fund}
          walletNode={walletNode}
          onSaveNodeRpcUrl={walletActions.saveNodeRpcUrl}
        />
        <div className="panels">
          <ChargingPort
            key={session}
            ref={port}
            paidUntil={paidUntil === null ? null : new Date(paidUntil).toISOString()}
            mode={mode}
            onStop={actions.stopFutureCharges}
            onAddMinute={() => void actions.extendByOneMinute()}
            stopped={stopped}
            renewalPending={pending}
          >
            {canExpirePaidTimeNow && (
              <button className="previewExpire" disabled={!active || pending}
                onClick={() => void actions.expirePaidTimeNow()}>
                <Icon name="skip" />Expire now
              </button>
            )}
          </ChargingPort>
          <section className="controls" aria-label="Preview controls">
            <div className="row">
              <h2>Preview controls</h2>
              <button className="link" onClick={reset}><Icon name="reset" />Reset</button>
            </div>
            <label className="mode">
              Charging mode
              <select value={mode} disabled={sessionInProgress}
                onChange={(event) => setMode(event.target.value as ChargingMode)}>
                {modes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <fieldset disabled={sessionInProgress}>
              <legend>Starting time</legend>
              <div className="durations">
                {[1, 3, 5].map((value) => (
                  <button key={value} aria-pressed={minutes === value}
                    onClick={() => setMinutes(value)}>{value} min</button>
                ))}
              </div>
            </fieldset>
            <label className="mode">
              Pay with
              <select value={assetId} disabled={sessionInProgress}
                onChange={(event) => setAssetId(event.target.value)}>
                {ACCEPTED_CHARGING_ASSETS.map(({ id, displayName }) => <option key={id} value={id}>{displayName}</option>)}
              </select>
            </label>
            <button className="start" disabled={sessionInProgress || !canAffordSession}
              onClick={() => {
                port.current?.enableAudio();
                void actions.startSession({ mode, requestedMinutes: minutes, asset });
              }}>
              <Icon name="bolt" />Start
            </button>
            <p className="hint">
              <Icon name="clock" />
              {integrationMode === "simulated" ? "Simulated payments settle after 2 seconds." : "Payments settle over Fiber."}
            </p>
            {!canAffordSession && (
              <p className="failure" data-testid="funding-needed">
                Add funds to your wallet to start. This session needs a {formatAssetAmount(quote.channelFundingAmount, asset)} channel
                deposit, and whatever is unused returns to your wallet when the channel closes.
              </p>
            )}
            {snapshot.failureMessage && <p className="failure" role="alert">{snapshot.failureMessage}</p>}
            <div className="details">
              <div className="row">
                <span>Quote</span>
                <strong>{formatAssetAmount(quote.initialCharge, asset)}</strong>
              </div>
              <div className="row">
                <span>Channel deposit</span>
                <strong>{formatAssetAmount(quote.channelFundingAmount, asset)}</strong>
              </div>
              <div className="row">
                <span>Channel</span>
                <strong>
                  {CHANNEL_PHASE_LABELS[snapshot.channelPhase]}
                  {snapshot.channelSpendableBalance !== null && ` · ${formatAssetAmount(snapshot.channelSpendableBalance, asset)} left`}
                </strong>
              </div>
              <div className="row">
                <span>Session</span><strong role="status">{status}</strong>
              </div>
              <div className="row">
                <code>paidUntil</code>
                <code>{paidUntil === null ? "null" : new Date(paidUntil).toISOString().slice(11, 19) + " UTC"}</code>
              </div>
            </div>
          </section>
        </div>
      </main>
    </>
  );
}
