"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, type ReactNode } from "react";
import { useChime } from "./useChime";
import { usePort } from "./usePort";
import styles from "./ChargingPort.module.css";

export type ChargingMode = "fixed-time" | "continuous" | "tap-to-extend";
export type ChargingPortHandle = { enableAudio: () => void };
export type ChargingPortProps = {
  /** ISO 8601 with timezone, Unix milliseconds, or null before settlement. */
  paidUntil: string | number | null;
  mode: ChargingMode;
  startedAtEpochMs?: number | null;
  requestedMinutes?: number | null;
  paidMinutes?: number;
  onStop: () => void;
  onBatteryFull?: () => void;
  onBatteryLevelChange?: (level: number) => void;
  onAddMinute?: () => void;
  stopped?: boolean;
  renewalPending?: boolean;
  /** Optional actions, such as the local preview's manual expiry control. */
  children?: ReactNode;
};

function BatteryGauge({ level }: { level: number }) {
  return (
    <div className={styles.gauge}>
      <svg aria-hidden="true" viewBox="0 0 120 120">
        <circle cx="60" cy="60" r="56" />
        <circle cx="60" cy="60" r="56" pathLength="100"
          strokeDasharray={`${level} 100`} strokeLinecap={level ? "round" : "butt"} />
      </svg>
      <svg aria-hidden="true" viewBox="0 0 24 24" className={styles.bolt}>
        <path d="M14 1 3 14h8l-1 9 11-13h-8z" />
      </svg>
      <strong aria-label={`Battery ${level}%`}>{level}<span>%</span></strong>
    </div>
  );
}

function ChargingTimer({ seconds, label }: { seconds: number; label: string }) {
  const minutes = Math.floor(seconds / 60);
  const time = [minutes, seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");
  return (
    <div className={styles.time}>
      <span role="timer" aria-label={label}>{time}</span>
      {label}
    </div>
  );
}

export const ChargingPort = forwardRef<ChargingPortHandle, ChargingPortProps>(
  function ChargingPort({
    paidUntil, mode, startedAtEpochMs, requestedMinutes, paidMinutes,
    onStop, onAddMinute, onBatteryFull, onBatteryLevelChange, stopped, renewalPending, children,
  }, ref) {
    const { enableAudio, chime } = useChime();
    useImperativeHandle(ref, () => ({ enableAudio }), [enableAudio]);
    const { level, seconds, paidClockEpochMs, batteryReady } = usePort(paidUntil);
    const batteryFull = mode !== "tap-to-extend" && batteryReady && level === 100;
    const on = seconds > 0 && !batteryFull && !(mode === "continuous" && stopped);
    const billsByMinute = mode !== "tap-to-extend";
    const currentMinute = on ? (seconds - 1) % 60 + 1 : 0;
    const elapsed = startedAtEpochMs == null ? null : Math.max(0, Math.floor((paidClockEpochMs - startedAtEpochMs) / 1000));
    // A gap between payments does not use up a fixed-time session's purchased minutes.
    const charged = elapsed === null || paidMinutes === undefined ? elapsed : Math.min(elapsed, Math.max(0, paidMinutes * 60 - seconds));
    const fixedRemaining = requestedMinutes == null || charged === null ? null : Math.max(0, requestedMinutes * 60 - charged);
    const reportedFull = useRef(false);
    const dialogRef = useRef<HTMLDialogElement>(null);
    const telemetryRef = useRef<HTMLDivElement>(null);
    const cableRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
      if (batteryReady) onBatteryLevelChange?.(level);
    }, [batteryReady, level, onBatteryLevelChange]);

    useEffect(() => {
      if (!batteryFull || paidUntil === null) {
        reportedFull.current = false;
      } else if (!reportedFull.current && onBatteryFull) {
        reportedFull.current = true;
        onBatteryFull();
      }
    }, [batteryFull, paidUntil, onBatteryFull]);

    useEffect(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;

      if (on) {
        if (!dialog.open) {
          dialog.showModal();
          telemetryRef.current?.focus({ preventScroll: true });
          chime();
        }
        return;
      }

      if (!dialog.open) return;
      const animations = cableRef.current?.getAnimations() ?? [];
      if (!animations.length) {
        dialog.close();
        return;
      }

      // Keep the page covered until the cable leaves. A new paid interval can
      // reopen charging while the exit animation is running.
      let cancelled = false;
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
        if (!cancelled) dialog.close();
      });
      return () => { cancelled = true; };
    }, [on, chime]);

    function addMinute() {
      enableAudio();
      onAddMinute?.();
    }

    return (
      <>
        <section className={styles.card} aria-label="Simulated charging">
          <header className={styles.header}>
            <h2>Simulated charging</h2>
            <span className={styles.status} role="status">Port {on ? "On" : "Off"}</span>
          </header>

          <div className={styles.scene}>
            <div className={styles.device}>
              <div className={styles.cable} aria-hidden="true">
                <div className={styles.plug} />
              </div>
              <div className={styles.phone}>
                <div className={styles.screen}>
                  <BatteryGauge level={level} />
                  <span className={styles.state}>{on ? "Charging" : "Standby"}</span>
                  <ChargingTimer seconds={on ? seconds : 0} label="Paid time remaining" />
                </div>
              </div>
            </div>
          </div>
        </section>

        <dialog ref={dialogRef} className={styles.overlay} aria-label="Simulated charging"
          data-on={on} onCancel={(event) => event.preventDefault()}>
          <div className={styles.overlayHeader}>
            <span className={styles.overlayLabel}>Simulated charging</span>
            {children && <div className={styles.extraActions}>{children}</div>}
          </div>
          <div className={styles.telemetry} ref={telemetryRef} tabIndex={-1}>
            <BatteryGauge level={level} />
            <div className={styles.overlayTimers}>
              {mode === "continuous" && elapsed !== null && (
                <ChargingTimer seconds={elapsed} label="Elapsed time" />
              )}
              {mode === "fixed-time" && fixedRemaining !== null && (
                <ChargingTimer seconds={fixedRemaining} label="Session time remaining" />
              )}
              <ChargingTimer seconds={billsByMinute ? currentMinute : on ? seconds : 0}
                label={billsByMinute ? "Current paid minute" : "Paid time remaining"} />
            </div>
            <div className={styles.overlayStatus} role="status">
              {batteryFull ? "Battery full" : !on
                ? stopped ? "Charging stopped" : "Paid time expired"
                : stopped ? "Stopping at expiry" : renewalPending ? "Payment pending" : ""}
            </div>
          </div>
          <div className={styles.overlayActions}>
            <button type="button" className={styles.stop} onClick={onStop} disabled={!on || stopped}>
              Stop
            </button>
            {mode === "tap-to-extend" && (
              <button type="button" className={styles.addMinute} onClick={addMinute}
                disabled={!on || stopped || renewalPending || !onAddMinute}>
                Add 1 minute
              </button>
            )}
          </div>
          <div className={styles.cableSlot} aria-hidden="true">
            <div className={styles.overlayCable} ref={cableRef}>
              <div className={styles.plug} />
            </div>
          </div>
        </dialog>
      </>
    );
  },
);
