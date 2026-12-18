"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useChargingSessionController, type UseChargingSessionResult } from "./useChargingSession";

const ChargingSessionContext = createContext<UseChargingSessionResult | null>(null);

export function ChargingSessionProvider({ children }: { children: ReactNode }) {
  const session = useChargingSessionController();
  return <ChargingSessionContext.Provider value={session}>{children}</ChargingSessionContext.Provider>;
}

export function useChargingSession(): UseChargingSessionResult {
  const value = useContext(ChargingSessionContext);
  if (!value) throw new Error("useChargingSession must be used inside ChargingSessionProvider");
  return value;
}
