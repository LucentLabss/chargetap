"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChargingAsset } from "charging-app-api/core";
import {
  createSessionBackends,
  readConfiguredFiberIntegrationMode,
  type FiberIntegrationMode,
  type SessionBackends,
} from "./createSessionBackends";
import { fundWallet, saveWalletNodeRpcUrl } from "./walletFunding";
import { createLocalStorageWalletRepository } from "./walletRepository";
import {
  createWalletSessionController,
  INITIAL_CHARGING_SESSION_SNAPSHOT,
  type ChargingSessionSnapshot,
  type WalletSessionController,
} from "./walletSessionController";
import type { WalletRepository } from "charging-app-api/core";

export type ChargingSessionActions = Pick<
  WalletSessionController,
  "startSession" | "extendByOneMinute" | "stopFutureCharges" | "expirePaidTimeNow" | "reset"
>;

export type WalletNodeStatus = {
  rpcUrl: string | null;
  connection: "not-configured" | "checking" | "connected" | "unreachable";
  publicKey: string | null;
  message: string | null;
};

export type WalletActions = {
  fund(asset: ChargingAsset, wholeUnits: number): void;
  saveNodeRpcUrl(nodeRpcUrl: string): Promise<void>;
};

export type UseChargingSessionResult = {
  snapshot: ChargingSessionSnapshot;
  walletBalances: Record<string, bigint> | null;
  walletNode: WalletNodeStatus;
  integrationMode: FiberIntegrationMode;
  canExpirePaidTimeNow: boolean;
  actions: ChargingSessionActions;
  walletActions: WalletActions;
};

const WALLET_NODE_NOT_CONFIGURED: WalletNodeStatus = {
  rpcUrl: null,
  connection: "not-configured",
  publicKey: null,
  message: null,
};

function describeFailure(failure: unknown): string {
  return failure instanceof Error ? failure.message : "The wallet node could not be reached";
}

export function useChargingSession(accountId: string): UseChargingSessionResult {
  const [snapshot, setSnapshot] = useState(INITIAL_CHARGING_SESSION_SNAPSHOT);
  const [walletBalances, setWalletBalances] = useState<Record<string, bigint> | null>(null);
  const [walletNode, setWalletNode] = useState<WalletNodeStatus>(WALLET_NODE_NOT_CONFIGURED);
  const controllerRef = useRef<WalletSessionController | null>(null);
  const backendsRef = useRef<SessionBackends | null>(null);
  const walletRepositoryRef = useRef<WalletRepository | null>(null);
  const integrationMode = readConfiguredFiberIntegrationMode();

  const refreshWalletNode = useCallback(async () => {
    const backends = backendsRef.current;
    const walletRepository = walletRepositoryRef.current;
    if (!backends || !walletRepository || integrationMode !== "node") return;
    const { nodeRpcUrl } = walletRepository.loadOrCreateWalletForAccount(accountId);
    if (!nodeRpcUrl) {
      setWalletNode(WALLET_NODE_NOT_CONFIGURED);
      return;
    }
    setWalletNode({ rpcUrl: nodeRpcUrl, connection: "checking", publicKey: null, message: null });
    try {
      const publicKey = await backends.walletGateway.readNodePublicKey();
      setWalletNode({ rpcUrl: nodeRpcUrl, connection: "connected", publicKey, message: null });
    } catch (failure) {
      setWalletNode({ rpcUrl: nodeRpcUrl, connection: "unreachable", publicKey: null, message: describeFailure(failure) });
    }
  }, [accountId, integrationMode]);

  useEffect(() => {
    const walletRepository = createLocalStorageWalletRepository();
    const refreshWalletBalances = () => setWalletBalances(backends.readWalletBalances());
    const backends = createSessionBackends({
      mode: integrationMode,
      accountId,
      walletRepository,
      onWalletBalancesChanged: refreshWalletBalances,
    });
    walletRepositoryRef.current = walletRepository;
    backendsRef.current = backends;
    refreshWalletBalances();
    void refreshWalletNode();
    const controller = createWalletSessionController({
      chargingServiceApi: backends.chargingServiceApi,
      walletGateway: backends.walletGateway,
      previewControls: backends.previewControls,
      onSnapshotChange: (nextSnapshot) => {
        setSnapshot(nextSnapshot);
        refreshWalletBalances();
      },
    });
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      backends.dispose();
      controllerRef.current = null;
      backendsRef.current = null;
      walletRepositoryRef.current = null;
    };
  }, [accountId, integrationMode, refreshWalletNode]);

  const actions = useMemo<ChargingSessionActions>(
    () => ({
      startSession: async (request) => controllerRef.current?.startSession(request),
      extendByOneMinute: async () => controllerRef.current?.extendByOneMinute(),
      stopFutureCharges: async () => controllerRef.current?.stopFutureCharges(),
      expirePaidTimeNow: async () => controllerRef.current?.expirePaidTimeNow(),
      reset: () => controllerRef.current?.reset(),
    }),
    [],
  );

  const walletActions = useMemo<WalletActions>(
    () => ({
      fund(asset, wholeUnits) {
        const walletRepository = walletRepositoryRef.current;
        if (!walletRepository) return;
        fundWallet({ walletRepository, accountId, asset, wholeUnits });
        setWalletBalances(backendsRef.current?.readWalletBalances() ?? null);
      },
      async saveNodeRpcUrl(nodeRpcUrl) {
        const walletRepository = walletRepositoryRef.current;
        if (!walletRepository) return;
        const trimmedUrl = nodeRpcUrl.trim();
        if (trimmedUrl !== "" && !/^https?:\/\//.test(trimmedUrl)) {
          setWalletNode({ ...WALLET_NODE_NOT_CONFIGURED, connection: "unreachable", message: "Enter an http:// or https:// URL" });
          return;
        }
        saveWalletNodeRpcUrl({ walletRepository, accountId, nodeRpcUrl: trimmedUrl === "" ? null : trimmedUrl });
        await refreshWalletNode();
      },
    }),
    [accountId, refreshWalletNode],
  );

  return {
    snapshot,
    walletBalances,
    walletNode,
    integrationMode,
    canExpirePaidTimeNow: integrationMode === "simulated",
    actions,
    walletActions,
  };
}
