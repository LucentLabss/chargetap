"use client";

import { useEffect, useRef, useState } from "react";
import { ChargingPort, type ChargingPortHandle } from "../components/charging-port/ChargingPort";

const paths = {
  bolt: "M14 2 3 14h8l-1 8 11-12h-8z",
  reset: "M3 11a9 9 0 1 1 2 7M3 4v7h7",
  add: "M12 5v14M5 12h14",
  stop: "M5 5h14v14H5z",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  skip: "M4 5v14l11-7zM19 5v14",
  code: "m7 6-6 6 6 6m10-12 6 6-6 6M14 4l-4 16",
};

function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      fill={name === "bolt" || name === "stop" ? "currentColor" : "none"}>
      <path d={paths[name]} />
    </svg>
  );
}

export default function Preview() {
  const port = useRef<ChargingPortHandle>(null);
  const [session, setSession] = useState(0);
  const [minutes, setMinutes] = useState(1);
  const [paidUntil, setPaidUntil] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [expired, setExpired] = useState(false);
  const payment = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(payment.current), []);

  useEffect(() => {
    if (paidUntil === null) return;
    const timeout = window.setTimeout(() => setExpired(true), paidUntil - Date.now());
    return () => window.clearTimeout(timeout);
  }, [paidUntil]);

  function pay(duration: number) {
    port.current?.enableAudio();
    setPending(true);
    payment.current = window.setTimeout(() => {
      setPaidUntil(Math.max(Date.now(), paidUntil ?? 0) + duration * 60_000);
      setExpired(false);
      setStopped(false);
      setPending(false);
    }, 2000);
  }

  function reset() {
    window.clearTimeout(payment.current);
    setPaidUntil(null);
    setPending(false);
    setStopped(false);
    setExpired(false);
    setMinutes(1);
    setSession((id) => id + 1);
  }

  const active = paidUntil !== null && !expired;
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
        <p>Try the simulator with sample timestamps. No Fiber payments are sent.</p>
        <div className="panels">
          <ChargingPort
            key={session}
            ref={port}
            paidUntil={paidUntil === null ? null : new Date(paidUntil).toISOString()}
          />
          <section className="controls" aria-label="Preview controls">
            <div className="row">
              <h2>Preview controls</h2>
              <button className="link" onClick={reset}><Icon name="reset" />Reset</button>
            </div>
            <fieldset disabled={pending || active}>
              <legend>Starting time</legend>
              <div className="durations">
                {[1, 3, 5].map((value) => (
                  <button key={value} aria-pressed={minutes === value}
                    onClick={() => setMinutes(value)}>{value} min</button>
                ))}
              </div>
            </fieldset>
            <button className="start" disabled={active || pending} onClick={() => pay(minutes)}>
              <Icon name="bolt" />Start
            </button>
            <div className="actions">
              <button disabled={!active || pending || stopped} onClick={() => pay(1)}>
                <Icon name="add" />Add 1 minute
              </button>
              <button disabled={!active || pending || stopped} onClick={() => setStopped(true)}>
                <Icon name="stop" />Stop
              </button>
            </div>
            <p className="hint">
              <Icon name="clock" />Sample payments settle after 2 seconds.
            </p>
            <div className="details">
              <div className="row">
                <span>Session</span><strong role="status">{status}</strong>
              </div>
              <div className="row">
                <code>paidUntil</code>
                <code>{paidUntil === null ? "null" : new Date(paidUntil).toISOString().slice(11, 19) + " UTC"}</code>
              </div>
            </div>
            <button className="link expire" disabled={!active || pending}
              onClick={() => { setPaidUntil(Date.now()); setExpired(true); }}>
              <Icon name="skip" />Expire now
            </button>
          </section>
        </div>
      </main>
    </>
  );
}
