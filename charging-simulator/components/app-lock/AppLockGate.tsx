"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clearPasscode, hasPasscode, setPasscode, verifyPasscode } from "../../lib/app-lock/passcode";
import { LockScreen } from "./LockScreen";

const RELOCK_AFTER_HIDDEN_MS = 5 * 60_000;
const MAX_ATTEMPTS_BEFORE_COOLDOWN = 5;
const COOLDOWN_MS = 30_000;

type AppLockContextValue = {
  passcodeEnabled: boolean;
  lock(): void;
  enablePasscode(passcode: string): Promise<void>;
  changePasscode(currentPasscode: string, nextPasscode: string): Promise<boolean>;
  disablePasscode(currentPasscode: string): Promise<boolean>;
  confirmPasscode(passcode: string): Promise<boolean>;
};

const AppLockContext = createContext<AppLockContextValue | null>(null);

type GateState = "checking" | "locked" | "open";

export function AppLockGate({ children }: { children: ReactNode }) {
  const [gate, setGate] = useState<GateState>("checking");
  const [passcodeEnabled, setPasscodeEnabled] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const failedAttempts = useRef(0);
  const hiddenAt = useRef<number | null>(null);

  useEffect(() => {
    const enabled = hasPasscode(window.localStorage);
    setPasscodeEnabled(enabled);
    setGate(enabled ? "locked" : "open");
  }, []);

  useEffect(() => {
    if (!passcodeEnabled) return;
    function handleVisibility() {
      if (document.visibilityState === "hidden") {
        hiddenAt.current = Date.now();
        return;
      }
      if (hiddenAt.current !== null && Date.now() - hiddenAt.current >= RELOCK_AFTER_HIDDEN_MS) setGate("locked");
      hiddenAt.current = null;
    }
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [passcodeEnabled]);

  const unlock = useCallback(async (passcode: string): Promise<boolean> => {
    if (Date.now() < cooldownUntil) return false;
    if (await verifyPasscode(window.localStorage, passcode)) {
      failedAttempts.current = 0;
      setGate("open");
      return true;
    }
    failedAttempts.current += 1;
    if (failedAttempts.current >= MAX_ATTEMPTS_BEFORE_COOLDOWN) {
      failedAttempts.current = 0;
      setCooldownUntil(Date.now() + COOLDOWN_MS);
    }
    return false;
  }, [cooldownUntil]);

  const value = useMemo<AppLockContextValue>(() => ({
    passcodeEnabled,
    lock: () => setGate("locked"),
    async enablePasscode(passcode) {
      await setPasscode(window.localStorage, passcode);
      setPasscodeEnabled(true);
    },
    async changePasscode(currentPasscode, nextPasscode) {
      if (!(await verifyPasscode(window.localStorage, currentPasscode))) return false;
      await setPasscode(window.localStorage, nextPasscode);
      return true;
    },
    async disablePasscode(currentPasscode) {
      if (!(await verifyPasscode(window.localStorage, currentPasscode))) return false;
      clearPasscode(window.localStorage);
      setPasscodeEnabled(false);
      return true;
    },
    confirmPasscode: (passcode) => verifyPasscode(window.localStorage, passcode),
  }), [passcodeEnabled]);

  if (gate === "checking") return null;
  return (
    <AppLockContext.Provider value={value}>
      {gate === "locked" ? <LockScreen onSubmit={unlock} cooldownUntil={cooldownUntil} /> : children}
    </AppLockContext.Provider>
  );
}

export function useAppLock(): AppLockContextValue {
  const value = useContext(AppLockContext);
  if (!value) throw new Error("useAppLock must be used inside AppLockGate");
  return value;
}
