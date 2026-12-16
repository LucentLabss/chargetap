"use client";

import { forwardRef, useImperativeHandle } from "react";
import { useChime } from "./useChime";
import { usePort } from "./usePort";
import styles from "./ChargingPort.module.css";

export type ChargingPortHandle = { enableAudio: () => void };
export type ChargingPortProps = {
  /** ISO 8601 with timezone, Unix milliseconds, or null before settlement. */
  paidUntil: string | number | null;
};

function countdown(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return [minutes, seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");
}

export const ChargingPort = forwardRef<ChargingPortHandle, ChargingPortProps>(
  function ChargingPort({ paidUntil }, ref) {
    const { enableAudio, chime } = useChime();
    useImperativeHandle(ref, () => ({ enableAudio }), [enableAudio]);
    const { level, seconds } = usePort(paidUntil, chime);
    const on = seconds > 0;

    return (
      <section className={styles.card} aria-label="Simulated charging" data-on={on}>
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
                <span className={styles.state}>{on ? "Charging" : "Standby"}</span>
                <div className={styles.time}>
                  <span role="timer" aria-label="Paid time remaining">{countdown(seconds)}</span>
                  Paid time remaining
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  },
);
