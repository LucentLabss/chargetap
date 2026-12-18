"use client";

import { useEffect, useState } from "react";
import { PASSCODE_LENGTH } from "../../lib/app-lock/passcode";
import { Icon } from "../app-shell/Icon";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"] as const;

export function PasscodePad(props: {
  title: string;
  subtitle?: string;
  onComplete: (passcode: string) => Promise<boolean>;
  errorMessage?: string;
  disabledUntil?: number;
}) {
  const [digits, setDigits] = useState("");
  const [rejected, setRejected] = useState(false);
  const [busy, setBusy] = useState(false);
  const { onComplete, disabledUntil = 0 } = props;

  async function submit(passcode: string) {
    setBusy(true);
    const accepted = await onComplete(passcode);
    setBusy(false);
    setDigits("");
    setRejected(!accepted);
  }

  function press(key: (typeof KEYS)[number]) {
    if (busy || key === "") return;
    setRejected(false);
    if (key === "back") {
      setDigits((current) => current.slice(0, -1));
      return;
    }
    const next = digits + key;
    setDigits(next);
    if (next.length === PASSCODE_LENGTH) void submit(next);
  }

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (/^\d$/.test(event.key)) press(event.key as (typeof KEYS)[number]);
      else if (event.key === "Backspace") press("back");
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });

  const coolingDown = Date.now() < disabledUntil;

  return (
    <div className="pad">
      <h2 className="pad-title">{props.title}</h2>
      <p className="pad-subtitle" role={rejected || coolingDown ? "alert" : undefined}>
        {coolingDown ? "Too many attempts. Try again in a moment." : rejected ? (props.errorMessage ?? "Incorrect passcode") : props.subtitle}
      </p>
      <div className="pad-dots" data-rejected={rejected} aria-label={`${digits.length} of ${PASSCODE_LENGTH} digits entered`}>
        {Array.from({ length: PASSCODE_LENGTH }, (_, index) => <span key={index} data-filled={index < digits.length} />)}
      </div>
      <div className="pad-keys">
        {KEYS.map((key, index) => (
          key === "" ? <span key={index} /> : (
            <button key={index} type="button" className="pad-key" disabled={busy || coolingDown}
              aria-label={key === "back" ? "Delete" : key} onClick={() => press(key)}>
              {key === "back" ? <Icon name="back" size={22} /> : key}
            </button>
          )
        ))}
      </div>
    </div>
  );
}

export function LockScreen({ onSubmit, cooldownUntil }: { onSubmit: (passcode: string) => Promise<boolean>; cooldownUntil: number }) {
  return (
    <div className="lock" role="dialog" aria-label="Locked">
      <PasscodePad title="Enter passcode" subtitle="Unlock ChargeTap" onComplete={onSubmit} disabledUntil={cooldownUntil} />
    </div>
  );
}
