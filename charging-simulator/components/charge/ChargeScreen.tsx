"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ACCEPTED_CHARGING_ASSETS,
  CKB_ASSET,
  findChargingAssetById,
  formatAssetAmount,
  quoteChargingSession,
  type ChannelPhase,
} from "@fiber/wallet";
import { Icon } from "../app-shell/Icon";
import { Select } from "../select/Select";
import { ChargingPort, type ChargingMode, type ChargingPortHandle } from "../charging-port/ChargingPort";
import { useFiberNode } from "../../lib/fiber-node/FiberNodeProvider";
import { upsertChargingHistoryRecord } from "../../lib/history/chargingHistory";
import { useProfile } from "../../lib/profile/ProfileProvider";
import { useChargingSession } from "../../lib/wallet-session/ChargingSessionProvider";
import { INITIAL_CHARGING_SESSION_SNAPSHOT } from "../../lib/wallet-session/walletSessionController";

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

export function ChargeScreen() {
  const router = useRouter();
  const port = useRef<ChargingPortHandle>(null);
  const sessionStartedAtMs = useRef(new Map<string, number>());
  const { state, balances, refreshBalances } = useFiberNode();
  const { snapshot: rawSnapshot, actions } = useChargingSession();
  const snapshot = rawSnapshot.beneficiaryUsername === null ? rawSnapshot : INITIAL_CHARGING_SESSION_SNAPSHOT;
  const friendSessionActive = rawSnapshot.beneficiaryUsername !== null && (rawSnapshot.paymentPending || (rawSnapshot.paidUntilEpochMs !== null && !rawSnapshot.paidTimeExpired));
  const [session, setSession] = useState(0);
  const [mode, setMode] = useState<ChargingMode>("tap-to-extend");
  const [minutes, setMinutes] = useState(1);
  const [assetId, setAssetId] = useState(CKB_ASSET.id);
  const { sponsoredSessions } = useProfile();

  const sponsored = sponsoredSessions.find((candidate) => candidate.paidUntilEpochMs !== null && candidate.paidUntilEpochMs > Date.now());

  const asset = findChargingAssetById(assetId) ?? CKB_ASSET;
  const quote = quoteChargingSession({ asset, mode, requestedMinutes: minutes });
  const { paidUntilEpochMs: paidUntil, paymentPending: pending, stopped, paidTimeExpired: expired } = snapshot;
  const active = paidUntil !== null && !expired;
  const sessionInProgress = active || pending;
  const walletReady = state.phase === "ready" && balances !== null;
  const availableFunds = balances?.availableByAssetId[asset.id] ?? 0n;
  const openChannelFunds = balances?.inChannelByAssetId[asset.id] ?? 0n;
  const openChannelCoversCharge = openChannelFunds >= quote.initialCharge;
  const shortfall = openChannelCoversCharge || availableFunds >= quote.channelFundingAmount
    ? 0n
    : quote.channelFundingAmount - availableFunds;

  useEffect(() => {
    if (snapshot.sessionId === null || snapshot.paidMinutes === 0) return;
    const startedAtMs = sessionStartedAtMs.current.get(snapshot.sessionId) ?? Date.now();
    sessionStartedAtMs.current.set(snapshot.sessionId, startedAtMs);
    upsertChargingHistoryRecord(window.localStorage, {
      sessionId: snapshot.sessionId,
      startedAtMs,
      mode,
      assetId,
      paidMinutes: snapshot.paidMinutes,
      totalCharged: snapshot.totalCharged.toString(),
      status: expired ? "completed" : "active",
    });
  }, [snapshot.sessionId, snapshot.paidMinutes, snapshot.totalCharged, expired, mode, assetId]);

  useEffect(() => {
    void refreshBalances().catch(() => undefined);
  }, [snapshot.channelPhase, snapshot.paidMinutes, refreshBalances]);

  function start() {
    if (shortfall > 0n) {
      router.push(`/wallet?asset=${asset.id}&shortfall=${shortfall.toString()}`);
      return;
    }
    port.current?.enableAudio();
    void actions.startSession({ mode, requestedMinutes: minutes, asset });
  }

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
    <div className="stack">
      <h1 className="sr-only">Charge</h1>
      {friendSessionActive && <p className="sponsor-banner" role="status">You are paying for @{rawSnapshot.beneficiaryUsername}. Stop that session to charge your own phone.</p>}
      {sponsored && <p className="sponsor-banner" role="status">@{sponsored.sponsorUsername ?? "a friend"} is paying for your charging.</p>}
      <div className="panels">
        <ChargingPort
          key={session}
          ref={port}
          paidUntil={(paidUntil ?? sponsored?.paidUntilEpochMs ?? null) === null ? null : new Date((paidUntil ?? sponsored?.paidUntilEpochMs)!).toISOString()}
          mode={sponsored && paidUntil === null ? sponsored.mode : mode}
          onStop={actions.stopFutureCharges}
          onAddMinute={() => void actions.extendByOneMinute()}
          stopped={stopped}
          renewalPending={pending}
        />
        <section className="controls" aria-label="Session controls">
          <div className="row">
            <h2>New session</h2>
            <button className="link" onClick={reset}><Icon name="reset" />Reset</button>
          </div>
          <div className="mode">
            <span>Charging mode</span>
            <Select value={mode} disabled={sessionInProgress} label="Charging mode"
              onChange={(next) => setMode(next as ChargingMode)}
              options={modes.map(({ value, label }) => ({ value, label }))} />
          </div>
          <fieldset disabled={sessionInProgress}>
            <legend>Starting time</legend>
            <div className="durations">
              {[1, 3, 5].map((value) => (
                <button key={value} aria-pressed={minutes === value}
                  onClick={() => setMinutes(value)}>{value} min</button>
              ))}
            </div>
          </fieldset>
          <div className="mode">
            <span>Pay with</span>
            <Select value={assetId} disabled={sessionInProgress} label="Pay with"
              onChange={setAssetId}
              options={ACCEPTED_CHARGING_ASSETS.map(({ id, displayName }) => ({ value: id, label: displayName }))} />
          </div>
          <button className="primary start" disabled={sessionInProgress || friendSessionActive || !walletReady} onClick={start}>
            <Icon name="bolt" />Start
          </button>
          <Link href="/charge/friend" className="button secondary" style={{ marginTop: 10 }}>
            <Icon name="user" />Pay for a friend
          </Link>
          <p className="hint">
            <Icon name="clock" />
            {walletReady ? "Payments settle over Fiber." : "Starting your wallet…"}
          </p>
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
    </div>
  );
}
