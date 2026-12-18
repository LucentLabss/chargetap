"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ACCEPTED_CHARGING_ASSETS,
  createFiberJsonRpcClient,
  createWalletNodeGateway,
  encodeCkbFullAddress,
  readOnChainBalance,
  readOwnChannelBalances,
  resolveNetworkPrefixForInvoiceCurrency,
  type FiberJsonRpcClient,
  type ScriptDescriptor,
  type WalletFiberGateway,
} from "@fiber/wallet";
import { startBrowserFiberNode, TESTNET_BOOTNODE_ADDRESSES, type BrowserFiberNode } from "./browserFiberNode";
import { deriveNodeKeys, loadOrCreateRecoveryKey, replaceRecoveryKey } from "./walletSeed";

const DEFAULT_CKB_RPC_URL = "https://testnet.ckb.dev/rpc";
const DEFAULT_INVOICE_CURRENCY = "Fibt";
const BALANCE_REFRESH_INTERVAL_MS = 8_000;
const PAYMENT_POLL_INTERVAL_MS = 1000;

export type WalletBalances = {
  availableByAssetId: Record<string, bigint>;
  inChannelByAssetId: Record<string, bigint>;
};

export type FiberNodeState =
  | { phase: "starting" }
  | { phase: "ready"; nodePublicKey: string; depositAddress: string; fundingLockScript: ScriptDescriptor }
  | { phase: "failed"; message: string };

export type FiberNodeContextValue = {
  state: FiberNodeState;
  walletGateway: WalletFiberGateway | null;
  nodeRpcClient: FiberJsonRpcClient | null;
  chainRpcClient: FiberJsonRpcClient;
  invoiceCurrency: string;
  balances: WalletBalances | null;
  refreshBalances(): Promise<void>;
  recoveryKey: string | null;
  restoreFromRecoveryKey(recoveryKey: string): void;
};

const FiberNodeContext = createContext<FiberNodeContextValue | null>(null);

function describeFailure(failure: unknown): string {
  return failure instanceof Error ? failure.message : "The wallet node failed to start";
}

export function readCkbRpcUrl(): string {
  return process.env.NEXT_PUBLIC_CKB_RPC_URL || DEFAULT_CKB_RPC_URL;
}

export function readInvoiceCurrency(): string {
  return process.env.NEXT_PUBLIC_FIBER_INVOICE_CURRENCY || DEFAULT_INVOICE_CURRENCY;
}

export function FiberNodeProvider({ children }: { children: ReactNode }) {
  const invoiceCurrency = readInvoiceCurrency();
  const chainRpcClient = useMemo(() => createFiberJsonRpcClient({ endpointUrl: readCkbRpcUrl() }), []);
  const [state, setState] = useState<FiberNodeState>({ phase: "starting" });
  const [nodeRpcClient, setNodeRpcClient] = useState<FiberJsonRpcClient | null>(null);
  const [balances, setBalances] = useState<WalletBalances | null>(null);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [restartCount, setRestartCount] = useState(0);
  const fundingLockScriptRef = useRef<ScriptDescriptor | null>(null);
  const nodeRpcClientRef = useRef<FiberJsonRpcClient | null>(null);

  useEffect(() => {
    let cancelled = false;
    let startedNode: BrowserFiberNode | null = null;
    setState({ phase: "starting" });
    setNodeRpcClient(null);
    setBalances(null);

    async function startNode() {
      try {
        const key = loadOrCreateRecoveryKey(window.localStorage);
        setRecoveryKey(key);
        let rpcClient = window.chargetapFiberRpcOverride;
        if (!rpcClient) {
          startedNode = await startBrowserFiberNode({
            keys: await deriveNodeKeys(key),
            ckbRpcUrl: readCkbRpcUrl(),
            bootnodeAddresses: TESTNET_BOOTNODE_ADDRESSES,
          });
          rpcClient = startedNode.rpcClient;
          if (cancelled) {
            await startedNode.stop();
            return;
          }
        }
        const gateway = createWalletNodeGateway({ createRpcClient: () => rpcClient!, paymentPollIntervalMs: PAYMENT_POLL_INTERVAL_MS });
        const { publicKey, fundingLockScript } = await gateway.readNodeProfile();
        if (cancelled) return;
        fundingLockScriptRef.current = fundingLockScript;
        nodeRpcClientRef.current = rpcClient;
        setNodeRpcClient(rpcClient);
        setState({
          phase: "ready",
          nodePublicKey: publicKey,
          fundingLockScript,
          depositAddress: encodeCkbFullAddress(fundingLockScript, resolveNetworkPrefixForInvoiceCurrency(invoiceCurrency)),
        });
      } catch (failure) {
        if (!cancelled) setState({ phase: "failed", message: describeFailure(failure) });
      }
    }

    void startNode();
    return () => {
      cancelled = true;
      void startedNode?.stop().catch(() => undefined);
    };
  }, [invoiceCurrency, restartCount]);

  const refreshBalances = useCallback(async () => {
    const lockScript = fundingLockScriptRef.current;
    const rpcClient = nodeRpcClientRef.current;
    if (!lockScript || !rpcClient) return;
    const [available, inChannel] = await Promise.all([
      Promise.all(
        ACCEPTED_CHARGING_ASSETS.map((asset) => readOnChainBalance({ indexerClient: chainRpcClient, lockScript, asset })),
      ),
      readOwnChannelBalances({ rpcClient, assets: ACCEPTED_CHARGING_ASSETS }),
    ]);
    setBalances({
      availableByAssetId: Object.fromEntries(ACCEPTED_CHARGING_ASSETS.map((asset, index) => [asset.id, available[index]!])),
      inChannelByAssetId: inChannel,
    });
  }, [chainRpcClient]);

  useEffect(() => {
    if (state.phase !== "ready") return;
    let inFlightSince = 0;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      if (inFlightSince && Date.now() - inFlightSince < 20_000) return;
      inFlightSince = Date.now();
      void refreshBalances()
        .catch(() => undefined)
        .finally(() => {
          inFlightSince = 0;
        });
    };
    refresh();
    const timer = setInterval(refresh, BALANCE_REFRESH_INTERVAL_MS);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [state.phase, refreshBalances]);

  const restoreFromRecoveryKey = useCallback((nextRecoveryKey: string) => {
    replaceRecoveryKey(window.localStorage, nextRecoveryKey);
    setRestartCount((count) => count + 1);
  }, []);

  const walletGateway = useMemo(
    () =>
      nodeRpcClient
        ? createWalletNodeGateway({ createRpcClient: () => nodeRpcClient, paymentPollIntervalMs: PAYMENT_POLL_INTERVAL_MS })
        : null,
    [nodeRpcClient],
  );

  const value = useMemo<FiberNodeContextValue>(
    () => ({
      state, walletGateway, nodeRpcClient, chainRpcClient, invoiceCurrency, balances, refreshBalances, recoveryKey, restoreFromRecoveryKey,
    }),
    [state, walletGateway, nodeRpcClient, chainRpcClient, invoiceCurrency, balances, refreshBalances, recoveryKey, restoreFromRecoveryKey],
  );

  return <FiberNodeContext.Provider value={value}>{children}</FiberNodeContext.Provider>;
}

export function useFiberNode(): FiberNodeContextValue {
  const value = useContext(FiberNodeContext);
  if (!value) throw new Error("useFiberNode must be used inside FiberNodeProvider");
  return value;
}
