"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useProfile } from "../../lib/profile/ProfileProvider";
import { useAppLock } from "../app-lock/AppLockGate";
import { PasscodePad } from "../app-lock/LockScreen";
import { isUsernameUsable, normalizeHandle, UsernameCheckField, useUsernameCheck } from "../friend/UsernameCheckField";

const ONBOARDED_STORAGE_KEY = "chargetap.onboarded.v1";

type Step = "username" | "passcode-create" | "passcode-confirm";

function StepDots({ step }: { step: Step }) {
  return (
    <div className="onboarding-steps" aria-hidden="true">
      <span data-active={step === "username"} />
      <span data-active={step !== "username"} />
    </div>
  );
}

export function OnboardingGate({ children }: { children: ReactNode }) {
  const { username, setUsername, profileApi } = useProfile();
  const { enablePasscode, passcodeEnabled } = useAppLock();
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const [step, setStep] = useState<Step>("username");
  const [draft, setDraft] = useState("");
  const [firstPasscode, setFirstPasscode] = useState("");
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const check = useUsernameCheck(draft);
  const claimedInThisFlow = useRef(false);

  useEffect(() => {
    setOnboarded(window.localStorage.getItem(ONBOARDED_STORAGE_KEY) === "true");
  }, []);

  useEffect(() => {
    if (onboarded === false && username !== null && !claimedInThisFlow.current) finish();
  }, [onboarded, username]);

  function finish() {
    window.localStorage.setItem(ONBOARDED_STORAGE_KEY, "true");
    setOnboarded(true);
  }

  async function claimUsername() {
    setClaiming(true);
    setClaimError(null);
    try {
      claimedInThisFlow.current = true;
      await setUsername(normalizeHandle(draft));
      setStep(passcodeEnabled ? "username" : "passcode-create");
      if (passcodeEnabled) finish();
    } catch (failure) {
      setClaimError(failure instanceof Error ? failure.message : "Could not save the username");
    } finally {
      setClaiming(false);
    }
  }

  if (onboarded === null) return null;
  if (onboarded) return <>{children}</>;

  const canClaim = isUsernameUsable(check, "claim") && profileApi !== null;

  return (
    <div className="onboarding" role="dialog" aria-label="Welcome to ChargeTap">
      <StepDots step={step} />
      {step === "username" && (
        <div className="onboarding-card">
          <h2>Choose a username</h2>
          <p className="caption">Friends use it to pay for your charging. We check it against registered usernames.</p>
          <UsernameCheckField label="Username" mode="claim" value={draft} onChange={setDraft} check={check} />
          {profileApi === null && check !== "empty" && <p className="caption">Preparing your wallet…</p>}
          {claimError && <p className="failure" role="alert" style={{ margin: 0, textAlign: "left" }}>{claimError}</p>}
          <button type="button" className="primary" disabled={!canClaim || claiming} onClick={() => void claimUsername()}>Continue</button>
          {check === "unreachable" && (
            <button type="button" className="onboarding-skip" onClick={() => setStep("passcode-create")}>Continue without a username</button>
          )}
        </div>
      )}
      {step === "passcode-create" && (
        <div className="onboarding-card" style={{ justifyItems: "center" }}>
          <PasscodePad key="create" title="Create a passcode" subtitle="Six digits to lock ChargeTap on this device"
            onComplete={async (code) => { setFirstPasscode(code); setStep("passcode-confirm"); return true; }} />
          <button type="button" className="onboarding-skip" onClick={finish}>Not now</button>
        </div>
      )}
      {step === "passcode-confirm" && (
        <div className="onboarding-card" style={{ justifyItems: "center" }}>
          <PasscodePad key="confirm" title="Confirm your passcode" subtitle="Enter the same six digits again" errorMessage="The passcodes do not match"
            onComplete={async (code) => {
              if (code !== firstPasscode) { setFirstPasscode(""); setStep("passcode-create"); return false; }
              await enablePasscode(code);
              finish();
              return true;
            }} />
          <button type="button" className="onboarding-skip" onClick={() => setStep("passcode-create")}>Start over</button>
        </div>
      )}
    </div>
  );
}
