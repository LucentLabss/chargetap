"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  ACCEPTED_CHARGING_ASSETS,
  CKB_ASSET,
  findChargingAssetById,
  formatAssetAmount,
  quoteChargingSession,
  type ChargingBoothView,
} from "@fiber/wallet";
import { BackLink } from "../app-shell/BackLink";
import { Icon } from "../app-shell/Icon";
import { ChargingDuration, getRequestedMinutes } from "../charge/ChargingDuration";
import type { ChargingMode } from "../charging-port/ChargingPort";
import { useFiberNode } from "../../lib/fiber-node/FiberNodeProvider";
import { formatTime } from "../../lib/format";
import { useProfile } from "../../lib/profile/ProfileProvider";
import { fetchChargingBooths } from "../../lib/wallet-session/chargingServiceApi";
import { useChargingSession } from "../../lib/wallet-session/ChargingSessionProvider";
import { normalizeHandle, UsernameCheckField, useUsernameCheck } from "./UsernameCheckField";

const MODES: { value: ChargingMode; label: string }[] = [
  { value: "fixed-time", label: "Fixed-time" },
  { value: "continuous", label: "Continuous" },
  { value: "tap-to-extend", label: "Tap-to-extend" },
];

function isLive(paidUntilEpochMs: number | null, stopped: boolean): boolean {
  return !stopped && paidUntilEpochMs !== null && paidUntilEpochMs > Date.now();
}

export function FriendSessionsScreen() {
  const { friendSessions } = useProfile();
  const { snapshot } = useChargingSession();
  const active = friendSessions.filter((session) => isLive(session.paidUntilEpochMs, session.stopped) ||
    (session.sessionId === snapshot.sessionId && snapshot.paymentPending));

  return (
    <div className="stack">
      <div>
        <BackLink href="/charge" label="Charge" />
        <h1 className="sr-only">Pay for a friend</h1>
      </div>
      <section className="card" aria-label="Friend sessions">
        <div className="card-header">
          <h2>Friend sessions</h2>
          <Link href="/charge/friend/new" className="button primary" style={{ minHeight: 38, fontSize: 14, padding: "0 16px" }}>
            <Icon name="plus" size={16} />New
          </Link>
        </div>
        {active.length === 0 ? (
          <p className="empty">No active friend sessions. Start one to pay for a friend&apos;s charging.</p>
        ) : (
          <div className="list">
            {active.map((session) => {
              const asset = findChargingAssetById(session.assetId) ?? CKB_ASSET;
              const name = session.beneficiaryUsername ?? "friend";
              const body = (
                <>
                  <span className="friend-main">
                    <span className="friend-avatar" aria-hidden="true">{name.slice(0, 1)}</span>
                    <span>
                      <span className="list-title" style={{ display: "block" }}>@{name}</span>
                      <span className="list-meta">{session.paidMinutes} min · {formatAssetAmount(BigInt(session.totalCharged), asset)}</span>
                    </span>
                  </span>
                  <span className="friend-state">
                    {session.paidUntilEpochMs === null ? "Starting" : `Until ${formatTime(session.paidUntilEpochMs)}`}
                  </span>
                </>
              );
              return session.sessionId === snapshot.sessionId ? (
                <Link key={session.sessionId} href="/charge/friend/session" className="friend-row">{body}</Link>
              ) : (
                <div key={session.sessionId} className="friend-row">{body}</div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export function NewFriendSessionScreen() {
  const router = useRouter();
  const { state, balances } = useFiberNode();
  const { snapshot, actions } = useChargingSession();
  const [friendUsername, setFriendUsername] = useState("");
  const [booths, setBooths] = useState<ChargingBoothView[]>([{ id: "booth-a", label: "Booth A", routed: false }]);
  const [boothId, setBoothId] = useState("booth-a");
  const [mode, setMode] = useState<ChargingMode>("tap-to-extend");
  const [startingMinutes, setStartingMinutes] = useState(1);
  const [fixedMinutes, setFixedMinutes] = useState("1");
  const [assetId, setAssetId] = useState(CKB_ASSET.id);
  const check = useUsernameCheck(friendUsername);

  useEffect(() => {
    let cancelled = false;
    void fetchChargingBooths("/api/charging").then((loaded) => {
      if (cancelled) return;
      setBooths(loaded);
      if (loaded[0] && !loaded.some((candidate) => candidate.id === boothId)) {
        setBoothId(loaded[0].id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const asset = findChargingAssetById(assetId) ?? CKB_ASSET;
  const requestedMinutes = getRequestedMinutes(mode, fixedMinutes, startingMinutes);
  const quote = requestedMinutes === null ? null : quoteChargingSession({ asset, mode, requestedMinutes });
  const walletReady = state.phase === "ready" && balances !== null;
  const availableFunds = balances?.availableByAssetId[asset.id] ?? 0n;
  const openChannelFunds = balances?.inChannelByAssetId[asset.id] ?? 0n;
  const shortfall = quote === null || openChannelFunds >= quote.initialCharge || availableFunds >= quote.channelFundingAmount
    ? 0n
    : quote.channelFundingAmount - availableFunds;
  const busy = snapshot.paymentPending || (snapshot.paidUntilEpochMs !== null && !snapshot.paidTimeExpired);

  function start() {
    if (requestedMinutes === null) return;
    if (shortfall > 0n) {
      router.push(`/wallet?asset=${asset.id}&shortfall=${shortfall.toString()}`);
      return;
    }
    void actions.startSession({ mode, requestedMinutes, asset, boothId, beneficiaryUsername: normalizeHandle(friendUsername) });
    router.push("/charge/friend/session");
  }

  return (
    <div className="stack">
      <div>
        <BackLink href="/charge/friend" label="Friend sessions" />
        <h1 className="sr-only">New friend session</h1>
      </div>
      <section className="controls" aria-label="New friend session">
        <div className="row"><h2>New friend session</h2></div>
        <UsernameCheckField value={friendUsername} onChange={setFriendUsername} check={check} />
        <label className="mode">
          Booth
          <select value={boothId} onChange={(event) => setBoothId(event.target.value)}>
            {booths.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="mode">
          Charging mode
          <select value={mode} onChange={(event) => setMode(event.target.value as ChargingMode)}>
            {MODES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <ChargingDuration mode={mode} fixedMinutes={fixedMinutes} setFixedMinutes={setFixedMinutes}
          startingMinutes={startingMinutes} setStartingMinutes={setStartingMinutes} disabled={busy} />
        <label className="mode">
          Pay with
          <select value={assetId} onChange={(event) => setAssetId(event.target.value)}>
            {ACCEPTED_CHARGING_ASSETS.map(({ id, displayName }) => <option key={id} value={id}>{displayName}</option>)}
          </select>
        </label>
        <button className="primary start" disabled={check !== "valid" || !walletReady || busy || requestedMinutes === null} onClick={start}>
          <Icon name="bolt" />Start
        </button>
        <p className="hint">
          <Icon name="clock" />
          {busy ? "Finish your current session first." : walletReady ? "Your wallet pays. They charge." : "Starting your wallet…"}
        </p>
        <div className="details">
          <div className="row"><span>{mode === "tap-to-extend" ? "Quote" : "Per minute"}</span><strong>{quote ? formatAssetAmount(quote.initialCharge, asset) : "—"}</strong></div>
          <div className="row"><span>Channel deposit</span><strong>{quote ? formatAssetAmount(quote.channelFundingAmount, asset) : "—"}</strong></div>
        </div>
      </section>
    </div>
  );
}

export function FriendSessionScreen() {
  const { snapshot, actions } = useChargingSession();
  const isFriendSession = snapshot.beneficiaryUsername !== null || snapshot.paymentPending;
  const active = snapshot.paidUntilEpochMs !== null && !snapshot.paidTimeExpired;
  const asset = CKB_ASSET;
  const status = snapshot.failureMessage ? "Failed" : snapshot.stopped && !active ? "Charging stopped" :
    snapshot.paymentPending ? "Payment pending" : snapshot.paidTimeExpired ? "Time expired" :
    snapshot.stopped ? "Stopped · using paid time" : active ? "Charging" : "Awaiting payment";

  return (
    <div className="stack">
      <div>
        <BackLink href="/charge/friend" label="Friend sessions" />
        <h1 className="sr-only">Friend session</h1>
      </div>
      {!isFriendSession ? (
        <section className="card" aria-label="Friend session">
          <p className="empty">There is no session to show. Start one from Friend sessions.</p>
        </section>
      ) : (
        <section className="card" aria-label="Friend session">
          <div className="card-header">
            <h2>{snapshot.beneficiaryUsername ? `@${snapshot.beneficiaryUsername}` : "Your friend"}</h2>
            <span className="badge" role="status">{status}</span>
          </div>
          <p className="caption">
            {snapshot.boothLabel ? `${snapshot.boothLabel} · ` : ""}Their charging port turns on while you keep paying. Stop any time.
          </p>
          <div className="tiles" style={{ marginTop: 18 }}>
            <div className="tile"><span className="tile-label">Paid time</span><span className="tile-value">{snapshot.paidMinutes} min</span></div>
            <div className="tile"><span className="tile-label">Spent</span><span className="tile-value">{formatAssetAmount(snapshot.totalCharged, asset)}</span></div>
          </div>
          {snapshot.failureMessage && <p className="failure" role="alert" style={{ marginTop: 14 }}>{snapshot.failureMessage}</p>}
          <div className="actions" style={{ marginTop: 18 }}>
            <button type="button" className="secondary" disabled={snapshot.stopped || (!active && !snapshot.paymentPending)}
              onClick={() => void actions.stopFutureCharges()}>Stop paying</button>
            {snapshot.mode === "tap-to-extend" && (
              <button type="button" className="secondary" disabled={!active || snapshot.stopped || snapshot.paymentPending}
                onClick={() => void actions.extendByOneMinute()}>Add 1 minute</button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
