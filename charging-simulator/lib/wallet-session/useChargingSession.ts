"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFiberNode } from "../fiber-node/FiberNodeProvider";
import { createHttpChargingServiceApi } from "./chargingServiceApi";
import {
  createWalletSessionController,
  INITIAL_CHARGING_SESSION_SNAPSHOT,
  type ChargingSessionSnapshot,
  type WalletSessionController,
} from "./walletSessionController";

const CHARGING_SERVICE_BASE_PATH = "/api/charging";

export type ChargingSessionActions = Pick<
  WalletSessionController,
  "startSession" | "extendByOneMinute" | "stopFutureCharges" | "reset"
>;

export type UseChargingSessionResult = {
  snapshot: ChargingSessionSnapshot;
  actions: ChargingSessionActions;
};

export function useChargingSessionController(): UseChargingSessionResult {
  const { state, walletGateway } = useFiberNode();
  const [snapshot, setSnapshot] = useState(INITIAL_CHARGING_SESSION_SNAPSHOT);
  const controllerRef = useRef<WalletSessionController | null>(null);
  const accountId = state.phase === "ready" ? state.nodePublicKey : null;

  useEffect(() => {
    if (!walletGateway || accountId === null) return;
    const controller = createWalletSessionController({
      chargingServiceApi: createHttpChargingServiceApi({ basePath: CHARGING_SERVICE_BASE_PATH, accountId }),
      walletGateway,
      onSnapshotChange: setSnapshot,
    });
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, [walletGateway, accountId]);

  const actions = useMemo<ChargingSessionActions>(
    () => ({
      startSession: async (request) => controllerRef.current?.startSession(request),
      extendByOneMinute: async () => controllerRef.current?.extendByOneMinute(),
      stopFutureCharges: async (reason) => controllerRef.current?.stopFutureCharges(reason),
      reset: () => controllerRef.current?.reset(),
    }),
    [],
  );

  return { snapshot, actions };
}
