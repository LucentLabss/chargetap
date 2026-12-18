"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  ACCEPTED_CHARGING_ASSETS,
  CKB_ASSET,
  findChargingAssetById,
  formatAssetAmount,
  MAX_REQUESTED_MINUTES,
  quoteChargingSession,
  readLatestChannelFundingTransactionHash,
  type ChannelPhase,
  type ChargingBoothView,
} from "@fiber/wallet";
import { Icon } from "../app-shell/Icon";
import { Select } from "../select/Select";
import { ChargingPort, type ChargingMode, type ChargingPortHandle } from "../charging-port/ChargingPort";
import { useFiberNode } from "../../lib/fiber-node/FiberNodeProvider";
import { readChargingHistory, upsertChargingHistoryRecord } from "../../lib/history/chargingHistory";
import { useProfile } from "../../lib/profile/ProfileProvider";
import { fetchChargingBooths } from "../../lib/wallet-session/chargingServiceApi";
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
  const { state, balances, refreshBalances, nodeRpcClient } = useFiberNode();
  const { snapshot: rawSnapshot, actions } = useChargingSession();
  const snapshot = rawSnapshot.beneficiaryUsername === null ? rawSnapshot : INITIAL_CHARGING_SESSION_SNAPSHOT;
  const friendSessionActive = rawSnapshot.beneficiaryUsername !== null && (rawSnapshot.paymentPending || (rawSnapshot.paidUntilEpochMs !== null && !rawSnapshot.paidTimeExpired));
  const [session, setSession] = useState(0);
  const [booths, setBooths] = useState<ChargingBoothView[]>([{ id: "booth-a", label: "Booth A", routed: false }]);
  const [boothId, setBoothId] = useState("booth-a");
  const [mode, setMode] = useState<ChargingMode>("tap-to-extend");
  const [minutes, setMinutes] = useState(1);
  const [assetId, setAssetId] = useState(CKB_ASSET.id);
  const { sponsoredSessions } = useProfile();

  useEffect(() => {
    let cancelled = false;
    const requestedBooth = new URLSearchParams(window.location.search).get("booth");
    void fetchChargingBooths("/api/charging").then((loaded) => {
      if (cancelled) return;
      setBooths(loaded);
      if (requestedBooth && loaded.some((candidate) => candidate.id === requestedBooth)) {
        setBoothId(requestedBooth);
      } else if (loaded[0] && !loaded.some((candidate) => candidate.id === boothId)) {
        setBoothId(loaded[0].id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const sponsored = sponsoredSessions.find((candidate) => candidate.paidUntilEpochMs !== null && candidate.paidUntilEpochMs > Date.now());

  const asset = findChargingAssetById(assetId) ?? CKB_ASSET;
  const requestedMinutes = mode === "continuous" ? 1 : minutes;
  const quote = quoteChargingSession({ asset, mode, requestedMinutes });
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
    const sessionId = snapshot.sessionId;
    const save = (fundingTransactionHash: string | undefined) =>
      upsertChargingHistoryRecord(window.localStorage, {
        sessionId,
        startedAtMs,
        mode,
        assetId,
        paidMinutes: snapshot.paidMinutes,
        totalCharged: snapshot.totalCharged.toString(),
        status: expired ? "completed" : "active",
        ...(fundingTransactionHash ? { fundingTransactionHash } : {}),
      });
    const known = readChargingHistory(window.localStorage).find((record) => record.sessionId === sessionId)?.fundingTransactionHash;
    save(known);
    if (known || !nodeRpcClient) return;
    let cancelled = false;
    void readLatestChannelFundingTransactionHash(nodeRpcClient)
      .then((hash) => { if (!cancelled && hash) save(hash); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [snapshot.sessionId, snapshot.paidMinutes, snapshot.totalCharged, expired, mode, assetId, nodeRpcClient]);

  useEffect(() => {
    void refreshBalances().catch(() => undefined);
  }, [snapshot.channelPhase, snapshot.paidMinutes, refreshBalances]);

  function start() {
    if (shortfall > 0n) {
      router.push(`/wallet?asset=${asset.id}&shortfall=${shortfall.toString()}`);
      return;
    }
    port.current?.enableAudio();
    void actions.startSession({ mode, requestedMinutes, asset, boothId });
  }

  function reset() {
    actions.reset();
    setBoothId(booths[0]?.id ?? "booth-a");
    setMinutes(1);
    setMode("tap-to-extend");
    setAssetId(CKB_ASSET.id);
    setSession((id) => id + 1);
  }

  const activeBoothLabel =
    snapshot.boothLabel ??
    sponsored?.boothLabel ??
    booths.find((candidate) => candidate.id === boothId)?.label ??
    boothId;
  const latestPayment = snapshot.payments[snapshot.payments.length - 1] ?? null;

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
            <span>Booth</span>
            <Select value={boothId} disabled={sessionInProgress} label="Booth"
              onChange={setBoothId}
              options={booths.map(({ id, label }) => ({ value: id, label }))} />
          </div>
          <div className="mode">
            <span>Charging mode</span>
            <Select value={mode} disabled={sessionInProgress} label="Charging mode"
              onChange={(next) => setMode(next as ChargingMode)}
              options={modes.map(({ value, label }) => ({ value, label }))} />
          </div>
          {mode !== "continuous" && (
            <div className="mode">
              <span className="slider-head">
                <label htmlFor="starting-time">Starting time</label>
                <output htmlFor="starting-time">{minutes} min</output>
              </span>
              <input id="starting-time" className="slider" type="range" min={1} max={MAX_REQUESTED_MINUTES} step={1}
                value={minutes} disabled={sessionInProgress}
                style={{ "--fill": `${((minutes - 1) / (MAX_REQUESTED_MINUTES - 1)) * 100}%` } as CSSProperties}
                onChange={(event) => setMinutes(Number(event.target.value))} />
              <span className="slider-scale" aria-hidden="true"><span>1</span><span>30</span><span>60</span></span>
            </div>
          )}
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
              <span>Booth</span>
              <strong>{activeBoothLabel}</strong>
            </div>
            <div className="row">
              <span>Rate</span>
              <strong>{formatAssetAmount(asset.pricePerMinute, asset)} / min</strong>
            </div>
            <div className="row">
              <span>Quote · {requestedMinutes} min</span>
              <strong>{formatAssetAmount(quote.initialCharge, asset)}</strong>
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
            {latestPayment && (
              <div className="row">
                <span>Receipt{snapshot.payments.length > 1 ? ` (${snapshot.payments.length})` : ""}</span>
                <code title={latestPayment.paymentHash}>
                  {`${latestPayment.paymentHash.slice(0, 10)}…${latestPayment.paymentHash.slice(-6)}`}
                </code>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
