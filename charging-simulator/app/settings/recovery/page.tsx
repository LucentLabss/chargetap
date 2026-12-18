"use client";

import { useState, type FormEvent } from "react";
import { useAppLock } from "../../../components/app-lock/AppLockGate";
import { BackLink } from "../../../components/app-shell/BackLink";
import { useFiberNode } from "../../../lib/fiber-node/FiberNodeProvider";
import { isValidRecoveryKey } from "../../../lib/fiber-node/walletSeed";

export default function Recovery() {
  const { recoveryKey, restoreFromRecoveryKey, state } = useFiberNode();
  const { passcodeEnabled, confirmPasscode } = useAppLock();
  const [revealed, setRevealed] = useState(false);
  const [asking, setAsking] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [passcodeError, setPasscodeError] = useState(false);
  const [candidate, setCandidate] = useState("");
  const candidateIsValid = isValidRecoveryKey(candidate.trim().toLowerCase());

  function toggle() {
    if (revealed) return setRevealed(false);
    if (passcodeEnabled) return setAsking(true);
    setRevealed(true);
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (await confirmPasscode(passcode)) {
      setRevealed(true);
      setAsking(false);
      setPasscodeError(false);
    } else {
      setPasscodeError(true);
    }
    setPasscode("");
  }

  return (
    <div className="stack">
      <div>
        <BackLink href="/settings" label="Settings" />
        <h1 className="sr-only">Recovery</h1>
      </div>
      <section className="card" aria-label="Wallet recovery">
        <div className="card-header"><h2>Recovery key</h2></div>
        <p className="caption">
          Save the recovery key somewhere safe. It is the only way to open this wallet on another device or after clearing this browser.
          Anyone who has it controls your funds.
        </p>
        {state.phase === "ready" && (
          <p className="caption" style={{ marginTop: 8 }}>Node ID <code>{state.nodePublicKey.slice(0, 12)}…{state.nodePublicKey.slice(-8)}</code></p>
        )}
        <div className="actions" style={{ marginTop: 16 }}>
          <button type="button" className="secondary" onClick={toggle}>{revealed ? "Hide recovery key" : "Show recovery key"}</button>
        </div>
        {asking && !revealed && (
          <form className="inline-form" onSubmit={(event) => void confirm(event)}>
            <label className="field">
              Enter your passcode to continue
              <input value={passcode} onChange={(event) => setPasscode(event.target.value.replace(/\D/g, ""))} type="password"
                inputMode="numeric" maxLength={6} autoComplete="off" />
            </label>
            <button type="submit" className="primary">Continue</button>
          </form>
        )}
        {passcodeError && <p className="failure" role="alert" style={{ marginTop: 10 }}>Incorrect passcode</p>}
        {revealed && recoveryKey && <p className="address" data-testid="recovery-key" style={{ marginTop: 14 }}>{recoveryKey}</p>}
      </section>
      <section className="card" aria-label="Restore wallet">
        <div className="card-header"><h2>Restore</h2></div>
        <label className="field" style={{ marginTop: 6 }}>
          Restore from a recovery key
          <input value={candidate} onChange={(event) => setCandidate(event.target.value)} placeholder="64-character recovery key" autoComplete="off" spellCheck={false} />
        </label>
        <div className="actions" style={{ marginTop: 12 }}>
          <button type="button" className="secondary" disabled={!candidateIsValid}
            onClick={() => { restoreFromRecoveryKey(candidate); setCandidate(""); }}>
            Restore wallet
          </button>
        </div>
      </section>
    </div>
  );
}
