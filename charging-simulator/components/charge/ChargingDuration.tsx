import { useId, type CSSProperties } from "react";
import { MAX_REQUESTED_MINUTES, type ChargingMode } from "@fiber/wallet";

export function getRequestedMinutes(mode: ChargingMode, fixedMinutes: string, startingMinutes: number) {
  if (mode === "continuous") return 1;
  if (mode === "tap-to-extend") return startingMinutes;

  const minutes = Number(fixedMinutes);
  return Number.isSafeInteger(minutes) && minutes > 0 && minutes <= MAX_REQUESTED_MINUTES ? minutes : null;
}

export function ChargingDuration({ mode, fixedMinutes, setFixedMinutes, startingMinutes, setStartingMinutes, disabled }: {
  mode: ChargingMode;
  fixedMinutes: string;
  setFixedMinutes: (minutes: string) => void;
  startingMinutes: number;
  setStartingMinutes: (minutes: number) => void;
  disabled: boolean;
}) {
  const startingTimeId = useId();
  if (mode === "continuous") {
    return <p className="mode">Billed by the minute until the battery is full, the balance runs low, or you tap Stop.</p>;
  }

  if (mode === "fixed-time") {
    return (
      <label className="mode">
        Charging duration (minutes)
        <input type="number" min={1} max={MAX_REQUESTED_MINUTES} step={1} required value={fixedMinutes} disabled={disabled}
          onChange={(event) => setFixedMinutes(event.target.value)} />
      </label>
    );
  }

  return (
    <div className="mode">
      <span className="slider-head">
        <label htmlFor={startingTimeId}>Starting time</label>
        <output htmlFor={startingTimeId}>{startingMinutes} min</output>
      </span>
      <input id={startingTimeId} className="slider" type="range" min={1} max={MAX_REQUESTED_MINUTES} step={1}
        value={startingMinutes} disabled={disabled}
        style={{ "--fill": `${((startingMinutes - 1) / (MAX_REQUESTED_MINUTES - 1)) * 100}%` } as CSSProperties}
        onChange={(event) => setStartingMinutes(Number(event.target.value))} />
      <span className="slider-scale" aria-hidden="true">
        <span>1</span><span>{Math.floor(MAX_REQUESTED_MINUTES / 2)}</span><span>{MAX_REQUESTED_MINUTES}</span>
      </span>
    </div>
  );
}
