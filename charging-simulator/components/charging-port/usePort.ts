import { useEffect, useRef, useState } from "react";

const STEP_MS = 30_000;
const FALLBACK_LEVEL = 18;

export function minutesUntilBatteryFull(level: number) {
  return Math.ceil((100 - level) * STEP_MS / 60_000);
}

async function readBattery() {
  try {
    const device = navigator as Navigator & {
      getBattery?: () => Promise<{ level: number }>;
    };
    const battery = await device.getBattery?.();
    const level = battery?.level;
    if (typeof level === "number" && level >= 0 && level <= 1) {
      return level === 1 ? 100 : Math.min(99, Math.round(level * 100));
    }
  } catch {
    // Some browsers expose getBattery but deny access.
  }
  return FALLBACK_LEVEL;
}

export function usePort(paidUntil: string | number | null) {
  const timestamp = typeof paidUntil === "string" ? Date.parse(paidUntil) : paidUntil;
  const until = timestamp && Number.isFinite(timestamp) ? timestamp : 0;
  const [startLevel, setStartLevel] = useState<number | null>(null);
  const battery = useRef<Promise<number> | null>(null);
  const clock = useRef({ at: 0, until: 0, chargedMs: 0 });
  const [display, setDisplay] = useState({ seconds: 0, steps: 0, paidClockEpochMs: 0 });

  useEffect(() => {
    // Reuse the initial read across React Strict Mode's effect replay.
    battery.current ??= readBattery();
    void battery.current.then(setStartLevel);
  }, []);

  useEffect(() => {
    let timer: number;

    function sync() {
      window.clearTimeout(timer);
      const now = Date.now();
      const previous = clock.current;
      // Count only the paid portion of the interval, even after a suspended tab.
      const elapsed = Math.max(0, Math.min(now, previous.until) - previous.at);
      const chargedMs = previous.chargedMs + elapsed;
      clock.current = { at: now, until, chargedMs };

      const left = Math.max(0, until - now);
      setDisplay({
        seconds: Math.ceil(left / 1000),
        steps: Math.floor(chargedMs / STEP_MS),
        paidClockEpochMs: Math.min(now, until),
      });

      if (left > 0) {
        const nextSecond = left % 1000 || 1000;
        const nextStep = STEP_MS - (chargedMs % STEP_MS);
        timer = window.setTimeout(sync, Math.min(nextSecond, nextStep));
      }
    }

    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("pageshow", sync);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pageshow", sync);
    };
  }, [until]);

  return {
    seconds: display.seconds,
    paidClockEpochMs: display.paidClockEpochMs,
    level: Math.min(100, (startLevel ?? FALLBACK_LEVEL) + display.steps),
    batteryReady: startLevel !== null,
  };
}
