"use client";

import { useCallback, useEffect, useState } from "react";
import { ACCEPTED_CHARGING_ASSETS, readFundingHistory, type FundingHistoryEntry } from "@fiber/wallet";
import { useFiberNode } from "./fiber-node/FiberNodeProvider";

export type FundingHistoryState =
  | { phase: "loading" }
  | { phase: "loaded"; entries: FundingHistoryEntry[] }
  | { phase: "failed"; message: string };

export function useFundingHistory() {
  const { state, chainRpcClient } = useFiberNode();
  const [history, setHistory] = useState<FundingHistoryState>({ phase: "loading" });
  const fundingLockScript = state.phase === "ready" ? state.fundingLockScript : null;

  const reload = useCallback(async () => {
    if (!fundingLockScript) return;
    try {
      const entries = await readFundingHistory({ rpcClient: chainRpcClient, lockScript: fundingLockScript, assets: ACCEPTED_CHARGING_ASSETS });
      setHistory({ phase: "loaded", entries });
    } catch (failure) {
      setHistory({ phase: "failed", message: failure instanceof Error ? failure.message : "Funding history is unavailable" });
    }
  }, [chainRpcClient, fundingLockScript]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { history, reload };
}
