import {
  findChargingAssetById,
  type ChannelPhase,
  type ChargingAsset,
  type ChargingMode,
  type ChargingPaymentReceipt,
  type ChargingServiceApi,
  type ChargingSessionView,
  type StartSessionRequest,
  type StopSessionReason,
  type WalletAction,
  type WalletFiberGateway,
} from "@fiber/wallet";

export type ChargingSessionSnapshot = {
  sessionId: string | null;
  boothId: string | null;
  boothLabel: string | null;
  beneficiaryUsername: string | null;
  mode: ChargingMode | null;
  requestedMinutes: number | null;
  paidMinutes: number;
  totalCharged: bigint;
  paidUntilEpochMs: number | null;
  paymentPending: boolean;
  stopped: boolean;
  paidTimeExpired: boolean;
  channelPhase: ChannelPhase;
  channelSpendableBalance: bigint | null;
  failureMessage: string | null;
  payments: ChargingPaymentReceipt[];
};

export type WalletSessionTiming = {
  pollIntervalMs: number;
  walletActionTimeoutMs: number;
};

export const DEFAULT_WALLET_SESSION_TIMING: WalletSessionTiming = {
  pollIntervalMs: 2_000,
  walletActionTimeoutMs: 60_000,
};

export const INITIAL_CHARGING_SESSION_SNAPSHOT: ChargingSessionSnapshot = {
  sessionId: null,
  boothId: null,
  boothLabel: null,
  beneficiaryUsername: null,
  mode: null,
  requestedMinutes: null,
  paidMinutes: 0,
  totalCharged: 0n,
  paidUntilEpochMs: null,
  paymentPending: false,
  stopped: false,
  paidTimeExpired: false,
  channelPhase: "none",
  channelSpendableBalance: null,
  failureMessage: null,
  payments: [],
};

export type WalletSessionController = {
  startSession(request: Omit<StartSessionRequest, "walletNodePublicKey" | "assetId"> & { asset: ChargingAsset }): Promise<void>;
  extendByOneMinute(): Promise<void>;
  stopFutureCharges(reason?: StopSessionReason): Promise<void>;
  reset(): void;
  dispose(): void;
};

function describeFailure(failure: unknown): string {
  return failure instanceof Error ? failure.message : "Unexpected charging failure";
}

export function createWalletSessionController(dependencies: {
  chargingServiceApi: ChargingServiceApi;
  walletGateway: WalletFiberGateway;
  onSnapshotChange: (snapshot: ChargingSessionSnapshot) => void;
  timing?: Partial<WalletSessionTiming>;
}): WalletSessionController {
  const { chargingServiceApi, walletGateway, onSnapshotChange } = dependencies;
  const timing = { ...DEFAULT_WALLET_SESSION_TIMING, ...dependencies.timing };

  let generation = 0;
  let disposed = false;
  let sessionId: string | null = null;
  let requestedMinutes: number | null = null;
  let latestView: ChargingSessionView | null = null;
  let startingSession = false;
  let stopRequested = false;
  let walletFailure: string | null = null;
  let lastExecutedActionId: string | null = null;
  let retainedChannel: Pick<ChargingSessionSnapshot, "channelPhase" | "channelSpendableBalance"> = {
    channelPhase: "none",
    channelSpendableBalance: null,
  };
  let drivingGeneration: number | null = null;
  let paidTimeExpiryTimer: ReturnType<typeof setTimeout> | undefined;
  let wakeUpPolling: (() => void) | null = null;
  let paymentSettledWaiters: Array<() => void> = [];

  function isCurrent(expectedGeneration: number): boolean {
    return !disposed && generation === expectedGeneration;
  }

  function buildSnapshot(): ChargingSessionSnapshot {
    const view = latestView;
    const paidUntilEpochMs = view?.paidUntilEpochMs ?? null;
    const sessionBusy = startingSession || (view !== null && view.phase !== "idle");
    return {
      sessionId: view?.sessionId ?? null,
      boothId: view?.boothId ?? null,
      boothLabel: view?.boothLabel ?? null,
      beneficiaryUsername: view?.beneficiaryUsername ?? null,
      mode: view?.mode ?? null,
      requestedMinutes: view?.requestedMinutes ?? requestedMinutes,
      paidMinutes: view?.paidMinutes ?? 0,
      totalCharged: BigInt(view?.totalCharged ?? "0"),
      paidUntilEpochMs,
      paymentPending: sessionBusy && !stopRequested && !view?.stopped && walletFailure === null && !view?.failureMessage,
      stopped: stopRequested || (view?.stopped ?? false),
      paidTimeExpired: paidUntilEpochMs !== null && paidUntilEpochMs <= Date.now(),
      ...retainedChannel,
      failureMessage: walletFailure ?? view?.failureMessage ?? null,
      payments: view?.payments ?? [],
    };
  }

  function releasePaymentSettledWaiters() {
    const waiters = paymentSettledWaiters;
    paymentSettledWaiters = [];
    for (const release of waiters) release();
  }

  function waitUntilPaymentSettled(): Promise<void> {
    if (disposed || !buildSnapshot().paymentPending) return Promise.resolve();
    return new Promise((resolve) => paymentSettledWaiters.push(resolve));
  }

  function publishSnapshot() {
    if (disposed) return;
    const snapshot = buildSnapshot();
    clearTimeout(paidTimeExpiryTimer);
    if (snapshot.paidUntilEpochMs !== null && !snapshot.paidTimeExpired) {
      paidTimeExpiryTimer = setTimeout(publishSnapshot, snapshot.paidUntilEpochMs - Date.now());
    }
    onSnapshotChange(snapshot);
    if (!snapshot.paymentPending) releasePaymentSettledWaiters();
  }

  function applyView(view: ChargingSessionView, viewGeneration: number) {
    if (!isCurrent(viewGeneration)) return;
    if (latestView?.stopped && !view.stopped) return;
    latestView = view;
    retainedChannel = {
      channelPhase: view.channelPhase,
      channelSpendableBalance: view.channelSpendableBalance === null ? null : BigInt(view.channelSpendableBalance),
    };
    publishSnapshot();
  }

  async function executeWalletAction(action: WalletAction) {
    if (action.type === "pay-invoice") {
      await walletGateway.payInvoice(action.invoiceAddress, { timeoutMs: timing.walletActionTimeoutMs });
      return;
    }
    const asset = findChargingAssetById(action.assetId);
    if (!asset) throw new Error(`The charging service asked for an unknown asset: ${action.assetId}`);
    await walletGateway.connectToMerchant(action.merchant);
    await walletGateway.openChannel({
      merchant: action.merchant,
      asset,
      fundingAmount: BigInt(action.fundingAmount),
    });
  }

  function needsPolling(view: ChargingSessionView): boolean {
    if (view.phase !== "idle") return true;
    const renewsAutomatically = view.mode !== "tap-to-extend" && !view.stopped && !view.failureMessage && view.paidUntilEpochMs !== null;
    return renewsAutomatically && !buildSnapshot().paidTimeExpired;
  }

  function waitForNextPoll(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(finish, timing.pollIntervalMs);
      function finish() {
        clearTimeout(timer);
        wakeUpPolling = null;
        resolve();
      }
      wakeUpPolling = finish;
    });
  }

  async function driveSession(driveGeneration: number) {
    if (drivingGeneration === driveGeneration) {
      wakeUpPolling?.();
      return;
    }
    drivingGeneration = driveGeneration;
    try {
      while (isCurrent(driveGeneration) && sessionId !== null && latestView !== null) {
        const action = latestView.pendingAction;
        if (!stopRequested && !latestView.stopped && action && action.actionId !== lastExecutedActionId) {
          lastExecutedActionId = action.actionId;
          await executeWalletAction(action);
        } else if (needsPolling(latestView)) {
          await waitForNextPoll();
        } else {
          return;
        }
        if (!isCurrent(driveGeneration)) return;
        applyView(await chargingServiceApi.readSession(sessionId), driveGeneration);
      }
    } catch (failure) {
      if (isCurrent(driveGeneration)) {
        walletFailure = describeFailure(failure);
        publishSnapshot();
      }
    } finally {
      if (drivingGeneration === driveGeneration) drivingGeneration = null;
    }
  }

  function resetSessionState() {
    sessionId = null;
    requestedMinutes = null;
    latestView = null;
    startingSession = false;
    stopRequested = false;
    walletFailure = null;
    lastExecutedActionId = null;
    clearTimeout(paidTimeExpiryTimer);
  }

  return {
    async startSession({ asset, ...request }) {
      generation += 1;
      const startGeneration = generation;
      wakeUpPolling?.();
      resetSessionState();
      requestedMinutes = request.requestedMinutes;
      startingSession = true;
      publishSnapshot();
      try {
        const walletNodePublicKey = await walletGateway.readNodePublicKey();
        const view = await chargingServiceApi.startSession({
          walletNodePublicKey,
          ...request,
          assetId: asset.id,
        });
        if (!isCurrent(startGeneration)) return;
        sessionId = view.sessionId;
        startingSession = false;
        applyView(view, startGeneration);
      } catch (failure) {
        if (!isCurrent(startGeneration)) return;
        startingSession = false;
        walletFailure = describeFailure(failure);
        publishSnapshot();
        return;
      }
      void driveSession(startGeneration);
      await waitUntilPaymentSettled();
    },

    async extendByOneMinute() {
      const activeGeneration = generation;
      if (sessionId === null || latestView?.mode !== "tap-to-extend" || latestView.phase !== "idle" || buildSnapshot().stopped) return;
      walletFailure = null;
      try {
        applyView(await chargingServiceApi.extendSession(sessionId), activeGeneration);
      } catch (failure) {
        if (!isCurrent(activeGeneration)) return;
        walletFailure = describeFailure(failure);
        publishSnapshot();
        return;
      }
      void driveSession(activeGeneration);
      await waitUntilPaymentSettled();
    },

    async stopFutureCharges(reason) {
      const activeGeneration = generation;
      if (sessionId === null || stopRequested || (latestView?.stopped && reason !== "battery-full")) return;
      stopRequested = true;
      publishSnapshot();
      try {
        applyView(await chargingServiceApi.stopSession(sessionId, reason), activeGeneration);
      } catch (failure) {
        if (!isCurrent(activeGeneration)) return;
        walletFailure = describeFailure(failure);
      } finally {
        if (isCurrent(activeGeneration)) {
          stopRequested = false;
          publishSnapshot();
        }
      }
    },

    reset() {
      generation += 1;
      wakeUpPolling?.();
      resetSessionState();
      publishSnapshot();
      releasePaymentSettledWaiters();
    },

    dispose() {
      disposed = true;
      generation += 1;
      clearTimeout(paidTimeExpiryTimer);
      wakeUpPolling?.();
      releasePaymentSettledWaiters();
    },
  };
}
