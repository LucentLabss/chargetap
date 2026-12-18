import { findChargingAssetById } from "../channel/assets.ts";
import { quoteChargingSession } from "../channel/quote.ts";
import type { ChargingAsset, MerchantFiberGateway, MerchantIdentity } from "../channel/types.ts";
import type {
  ChannelPhase,
  ChargingBoothView,
  ChargingSessionView,
  FriendSessionView,
  SessionPhase,
  SponsoredSessionView,
  StartSessionRequest,
  StopSessionReason,
} from "./contract.ts";
import { InvalidChargingRequestError, SessionNotFoundError } from "./errors.ts";
import type { SessionRecord, SessionStore } from "./sessionStore.ts";
import { createUsernameDirectory, normalizeUsername, type UsernameDirectory } from "./usernameDirectory.ts";

const MILLISECONDS_PER_MINUTE = 60_000;
const COMPRESSED_PUBLIC_KEY_PATTERN = /^0[23][0-9a-fA-F]{64}$/;
const SUPPORTED_CHARGING_MODES: readonly string[] = ["fixed-time", "continuous", "tap-to-extend"];

export type ChargingServiceTiming = {
  idleChannelCloseDelayMs: number;
  channelOpenTimeoutMs: number;
  renewalLeadMs: number;
  invoiceExpirySeconds: number;
  routingFeeBufferShannons: bigint;
};

export const DEFAULT_CHARGING_SERVICE_TIMING: ChargingServiceTiming = {
  idleChannelCloseDelayMs: 120_000,
  channelOpenTimeoutMs: 600_000,
  renewalLeadMs: 15_000,
  invoiceExpirySeconds: 300,
  routingFeeBufferShannons: 0n,
};

export type ChargingBoothEndpoint = {
  id: string;
  label: string;
  routed: boolean;
  invoiceGateway: Pick<MerchantFiberGateway, "createInvoice" | "readInvoiceStatus" | "readIdentity">;
};

export type ChargingBoothHealth = {
  id: string;
  label: string;
  reachable: boolean;
  publicKey?: string;
  error?: string;
};

export type ChargingServiceHealth = {
  reachable: boolean;
  publicKey?: string;
  error?: string;
  booths: ChargingBoothHealth[];
};

export type ChargingService = {
  listBooths(): ChargingBoothView[];
  startSession(accountId: string, request: StartSessionRequest): Promise<ChargingSessionView>;
  readSession(accountId: string, sessionId: string): Promise<ChargingSessionView>;
  extendSession(accountId: string, sessionId: string): Promise<ChargingSessionView>;
  stopSession(accountId: string, sessionId: string, reason?: StopSessionReason): Promise<ChargingSessionView>;
  stopSponsoredSession(accountId: string, sessionId: string): Promise<void>;
  listSponsoredSessions(accountId: string): Promise<SponsoredSessionView[]>;
  listFriendSessions(accountId: string): Promise<FriendSessionView[]>;
  restoreTimers(): Promise<void>;
  checkHealth(): Promise<ChargingServiceHealth>;
  readonly usernameDirectory: UsernameDirectory;
  dispose(): void;
};

type PaidTimeTimers = {
  expiry?: ReturnType<typeof setTimeout>;
  renewal?: ReturnType<typeof setTimeout>;
};

function describeFailure(failure: unknown): string {
  return failure instanceof Error ? failure.message : "Unexpected charging failure";
}

function derivePhase(record: SessionRecord): SessionPhase {
  if (record.pendingCharge) return "awaiting-payment";
  return record.queuedMinutes > 0 ? "preparing" : "idle";
}

function canRenew(record: SessionRecord): boolean {
  if (record.stopped || record.failureMessage || record.mode === "tap-to-extend") return false;
  if (record.batteryMinutes !== undefined && record.paidMinutes >= record.batteryMinutes) return false;
  return record.mode === "continuous" || record.paidMinutes < record.quote.requestedMinutes;
}

function deriveChannelPhase(record: SessionRecord): ChannelPhase {
  if (record.channel === null) return record.channelOpenRequestedAtEpochMs === null ? "none" : "opening";
  return record.channel.state;
}

function buildView(
  record: SessionRecord,
  boothLabel: string,
  beneficiaryUsername: string | null,
): ChargingSessionView {
  return {
    sessionId: record.sessionId,
    boothId: record.boothId,
    boothLabel,
    beneficiaryUsername,
    mode: record.mode,
    assetId: record.asset.id,
    requestedMinutes: record.quote.requestedMinutes,
    phase: derivePhase(record),
    paidUntilEpochMs: record.paidUntilEpochMs,
    paidMinutes: record.paidMinutes,
    totalCharged: record.totalCharged.toString(),
    stopped: record.stopped,
    channelPhase: deriveChannelPhase(record),
    channelSpendableBalance: record.channel ? record.channel.spendableBalance.toString() : null,
    pendingAction: record.pendingAction,
    failureMessage: record.failureMessage,
    payments: record.payments,
  };
}

function buildIdleCloseKey(record: Pick<SessionRecord, "accountId" | "walletNodePublicKey" | "asset">): string {
  return `${record.accountId}:${record.walletNodePublicKey}:${record.asset.id}`;
}

export function createChargingService(dependencies: {
  merchantGateway: MerchantFiberGateway;
  booths?: readonly ChargingBoothEndpoint[];
  sessionStore: SessionStore;
  usernameDirectory?: UsernameDirectory;
  timing?: Partial<ChargingServiceTiming>;
  now?: () => number;
  generateId?: () => string;
  onBackgroundFailure?: (failure: unknown) => void;
}): ChargingService {
  const { merchantGateway, sessionStore } = dependencies;
  const boothList: readonly ChargingBoothEndpoint[] =
    dependencies.booths && dependencies.booths.length > 0
      ? dependencies.booths
      : [{ id: "booth-a", label: "Booth A", routed: false, invoiceGateway: merchantGateway }];
  const boothsById = new Map(boothList.map((booth) => [booth.id, booth]));
  const defaultBooth = boothList[0]!;
  const usernameDirectory = dependencies.usernameDirectory ?? createUsernameDirectory();
  const timing = { ...DEFAULT_CHARGING_SERVICE_TIMING, ...dependencies.timing };
  const now = dependencies.now ?? Date.now;
  const generateId = dependencies.generateId ?? (() => crypto.randomUUID());
  const onBackgroundFailure = dependencies.onBackgroundFailure ?? ((failure) => console.error(failure));

  function resolveBooth(boothId: string): ChargingBoothEndpoint {
    return boothsById.get(boothId) ?? defaultBooth;
  }

  const sessionQueues = new Map<string, Promise<void>>();
  const paidTimeTimersBySessionId = new Map<string, PaidTimeTimers>();
  const idleCloseTimersByKey = new Map<string, ReturnType<typeof setTimeout>>();
  let merchantIdentityLookup: Promise<MerchantIdentity> | null = null;
  let disposed = false;

  function readMerchantIdentity(): Promise<MerchantIdentity> {
    merchantIdentityLookup ??= merchantGateway.readIdentity().catch((failure) => {
      merchantIdentityLookup = null;
      throw failure;
    });
    return merchantIdentityLookup;
  }

  function runExclusively<Result>(sessionId: string, task: () => Promise<Result>): Promise<Result> {
    const previousTask = sessionQueues.get(sessionId) ?? Promise.resolve();
    const result = previousTask.then(task);
    sessionQueues.set(sessionId, result.then(() => undefined, () => undefined));
    return result;
  }

  async function loadOwnedSession(accountId: string, sessionId: string): Promise<SessionRecord> {
    const record = await sessionStore.read(sessionId);
    if (!record || record.accountId !== accountId) throw new SessionNotFoundError();
    return record;
  }

  function recordFailure(record: SessionRecord, failure: unknown) {
    record.failureMessage = describeFailure(failure);
    record.queuedMinutes = 0;
    record.pendingCharge = null;
    record.pendingAction = null;
    record.channelOpenRequestedAtEpochMs = null;
    if (record.channel?.state === "ready" && (record.paidUntilEpochMs === null || record.paidUntilEpochMs <= now())) {
      scheduleIdleChannelClose(record);
    }
  }

  function clearPaidTimeTimers(sessionId: string) {
    const timers = paidTimeTimersBySessionId.get(sessionId);
    clearTimeout(timers?.expiry);
    clearTimeout(timers?.renewal);
    paidTimeTimersBySessionId.delete(sessionId);
  }

  function clearIdleChannelClose(key: string) {
    clearTimeout(idleCloseTimersByKey.get(key));
    idleCloseTimersByKey.delete(key);
  }

  function runInBackground(task: () => Promise<void>) {
    if (disposed) return;
    task().catch(onBackgroundFailure);
  }

  function schedulePaidTimeTimers(record: SessionRecord) {
    clearPaidTimeTimers(record.sessionId);
    clearIdleChannelClose(buildIdleCloseKey(record));
    const { sessionId, paidUntilEpochMs } = record;
    if (paidUntilEpochMs === null) return;
    const timers: PaidTimeTimers = {
      expiry: setTimeout(
        () => runInBackground(() => runExclusively(sessionId, () => handlePaidTimeExpired(sessionId))),
        Math.max(0, paidUntilEpochMs - now()),
      ),
    };
    if (canRenew(record)) {
      timers.renewal = setTimeout(
        () => runInBackground(() => runExclusively(sessionId, () => renewSession(sessionId))),
        Math.max(0, paidUntilEpochMs - timing.renewalLeadMs - now()),
      );
    }
    paidTimeTimersBySessionId.set(sessionId, timers);
  }

  function scheduleIdleChannelClose(record: SessionRecord) {
    const key = buildIdleCloseKey(record);
    const { walletNodePublicKey, asset } = record;
    clearIdleChannelClose(key);
    idleCloseTimersByKey.set(
      key,
      setTimeout(
        () => runInBackground(() => closeIdleChannel(key, walletNodePublicKey, asset)),
        timing.idleChannelCloseDelayMs,
      ),
    );
  }

  async function closeIdleChannel(key: string, walletNodePublicKey: string, asset: ChargingAsset) {
    idleCloseTimersByKey.delete(key);
    const channel = await merchantGateway.readChannelWithPeer(walletNodePublicKey, asset);
    if (channel?.state === "ready") await merchantGateway.closeChannelCooperatively(channel.channelId);
  }

  async function handlePaidTimeExpired(sessionId: string) {
    const record = await sessionStore.read(sessionId);
    if (!record || (record.paidUntilEpochMs ?? 0) > now()) return;
    clearPaidTimeTimers(sessionId);
    scheduleIdleChannelClose(record);
  }

  async function renewSession(sessionId: string) {
    const record = await sessionStore.read(sessionId);
    if (!record || !canRenew(record) || record.pendingCharge || record.queuedMinutes > 0) return;
    record.queuedMinutes = 1;
    await advance(record);
    await sessionStore.write(record);
  }

  function grantPaidMinutes(record: SessionRecord, minutes: number) {
    record.paidUntilEpochMs = Math.max(now(), record.paidUntilEpochMs ?? 0) + minutes * MILLISECONDS_PER_MINUTE;
    schedulePaidTimeTimers(record);
  }

  async function requestChannelOpening(record: SessionRecord) {
    record.pendingAction = {
      actionId: generateId(),
      type: "open-channel",
      merchant: await readMerchantIdentity(),
      assetId: record.asset.id,
      fundingAmount: record.quote.channelFundingAmount.toString(),
    };
    record.channelOpenRequestedAtEpochMs = now();
  }

  async function issueInvoice(record: SessionRecord, amount: bigint) {
    const minutes = record.queuedMinutes;
    const booth = resolveBooth(record.boothId);
    const invoice = await booth.invoiceGateway.createInvoice({
      amount,
      asset: record.asset,
      description: `${booth.label}: charging for ${minutes} minute${minutes === 1 ? "" : "s"}`,
      expirySeconds: timing.invoiceExpirySeconds,
    });
    record.pendingCharge = { minutes, amount, ...invoice };
    record.queuedMinutes = 0;
    record.pendingAction = { actionId: generateId(), type: "pay-invoice", invoiceAddress: invoice.invoiceAddress };
  }

  async function progressQueuedCharge(record: SessionRecord) {
    const { channel } = record;
    if (channel === null) {
      if (record.channelOpenRequestedAtEpochMs === null) {
        await requestChannelOpening(record);
        return;
      }
      if (now() - record.channelOpenRequestedAtEpochMs > timing.channelOpenTimeoutMs) {
        throw new Error("The wallet did not open the channel in time");
      }
      return;
    }

    record.channelOpenRequestedAtEpochMs = null;
    if (record.pendingAction?.type === "open-channel") record.pendingAction = null;
    if (channel.state !== "ready") return;

    const booth = resolveBooth(record.boothId);
    const chargeAmount = record.asset.pricePerMinute * BigInt(record.queuedMinutes);
    const requiredBalance = chargeAmount + (booth.routed ? timing.routingFeeBufferShannons : 0n);
    if (channel.spendableBalance >= requiredBalance) {
      await issueInvoice(record, chargeAmount);
      return;
    }
    if (record.paidUntilEpochMs !== null) throw new Error("The channel balance is too low for more charging time");
    await merchantGateway.closeChannelCooperatively(channel.channelId);
  }

  async function settlePendingCharge(record: SessionRecord) {
    const charge = record.pendingCharge;
    if (!charge) return;
    const booth = resolveBooth(record.boothId);
    const status = await booth.invoiceGateway.readInvoiceStatus(charge.paymentHash);
    if (status === "paid") {
      record.payments.push({
        paymentHash: charge.paymentHash,
        minutes: charge.minutes,
        amount: charge.amount.toString(),
        settledAtEpochMs: now(),
        ...(record.stopped ? { settledAfterStop: true } : {}),
      });
      record.pendingCharge = null;
      record.pendingAction = null;
      record.paidMinutes += charge.minutes;
      record.totalCharged += charge.amount;
      record.channel = await merchantGateway.readChannelWithPeer(record.walletNodePublicKey, record.asset);
      if (!record.stopped) {
        grantPaidMinutes(record, charge.minutes);
      } else if (
        record.channel?.state === "ready" &&
        (record.paidUntilEpochMs === null || record.paidUntilEpochMs <= now())
      ) {
        scheduleIdleChannelClose(record);
      }
      return;
    }
    if (status === "cancelled" || status === "expired") {
      throw new Error(`The invoice was ${status} before it was paid`);
    }
  }

  async function advance(record: SessionRecord) {
    try {
      record.channel = await merchantGateway.readChannelWithPeer(record.walletNodePublicKey, record.asset);
      await settlePendingCharge(record);
      if (record.pendingCharge === null && record.queuedMinutes > 0) await progressQueuedCharge(record);
    } catch (failure) {
      recordFailure(record, failure);
    }
  }

  function updateSession(
    accountId: string | null,
    sessionId: string,
    change: (record: SessionRecord) => Promise<void> | void,
  ): Promise<ChargingSessionView> {
    return runExclusively(sessionId, async () => {
      const record = accountId === null ? await sessionStore.read(sessionId) : await loadOwnedSession(accountId, sessionId);
      if (!record) throw new SessionNotFoundError();
      await change(record);
      await sessionStore.write(record);
      return buildView(
        record,
        resolveBooth(record.boothId).label,
        record.beneficiaryAccountId ? (usernameDirectory.findUsername(record.beneficiaryAccountId) ?? null) : null,
      );
    });
  }

  function stopCharging(record: SessionRecord, immediate: boolean) {
    record.stopped = true;
    record.queuedMinutes = 0;
    // Keep any invoice for settlement reconciliation, but offer no new wallet action.
    record.pendingAction = null;
    record.channelOpenRequestedAtEpochMs = null;
    clearTimeout(paidTimeTimersBySessionId.get(record.sessionId)?.renewal);
    const currentTime = now();
    if (immediate && record.paidUntilEpochMs !== null && record.paidUntilEpochMs > currentTime) {
      record.paidUntilEpochMs = currentTime;
      clearPaidTimeTimers(record.sessionId);
    }
    if (record.channel?.state === "ready" && (record.paidUntilEpochMs === null || record.paidUntilEpochMs <= currentTime)) {
      scheduleIdleChannelClose(record);
    }
  }

  return {
    usernameDirectory,
    listBooths() {
      return boothList.map(({ id, label, routed }) => ({ id, label, routed }));
    },

    async startSession(accountId, request) {
      const asset = findChargingAssetById(request.assetId);
      if (!asset) throw new InvalidChargingRequestError("assetId is not an accepted charging asset");
      if (!SUPPORTED_CHARGING_MODES.includes(request.mode)) throw new InvalidChargingRequestError("mode is not supported");
      if (!COMPRESSED_PUBLIC_KEY_PATTERN.test(request.walletNodePublicKey ?? "")) {
        throw new InvalidChargingRequestError("walletNodePublicKey must be a compressed public key in hex");
      }
      const requestedBoothId = request.boothId?.trim();
      const booth = requestedBoothId ? boothsById.get(requestedBoothId) : defaultBooth;
      if (!booth) {
        throw new InvalidChargingRequestError(`Unknown booth '${requestedBoothId}'`);
      }
      let beneficiaryAccountId: string | null = null;
      if (request.beneficiaryUsername !== undefined && request.beneficiaryUsername !== "") {
        beneficiaryAccountId = usernameDirectory.findAccountId(normalizeUsername(request.beneficiaryUsername)) ?? null;
        if (beneficiaryAccountId === null) throw new InvalidChargingRequestError("No user has that username");
      }
      let quote;
      const batteryMinutes = beneficiaryAccountId === null && request.mode !== "tap-to-extend" ? request.batteryMinutes : undefined;
      try {
        quote = quoteChargingSession({ asset, mode: request.mode, requestedMinutes: request.requestedMinutes, batteryMinutes });
      } catch (failure) {
        throw new InvalidChargingRequestError(describeFailure(failure));
      }

      const record: SessionRecord = {
        sessionId: generateId(),
        boothId: booth.id,
        accountId,
        beneficiaryAccountId,
        walletNodePublicKey: request.walletNodePublicKey,
        mode: request.mode,
        asset,
        quote,
        batteryMinutes,
        paidUntilEpochMs: null,
        paidMinutes: 0,
        totalCharged: 0n,
        stopped: false,
        queuedMinutes: request.mode === "tap-to-extend" ? request.requestedMinutes : 1,
        pendingCharge: null,
        channel: null,
        channelOpenRequestedAtEpochMs: null,
        pendingAction: null,
        failureMessage: null,
        payments: [],
      };
      clearIdleChannelClose(buildIdleCloseKey(record));
      await sessionStore.write(record);
      return updateSession(accountId, record.sessionId, advance);
    },

    readSession: (accountId, sessionId) => updateSession(accountId, sessionId, advance),

    extendSession: (accountId, sessionId) =>
      updateSession(accountId, sessionId, async (record) => {
        const extendable = record.mode === "tap-to-extend" && record.paidUntilEpochMs !== null && !record.stopped;
        if (!extendable || record.pendingCharge || record.queuedMinutes > 0) return;
        record.failureMessage = null;
        record.queuedMinutes = 1;
        await advance(record);
      }),

    stopSession: (accountId, sessionId, reason) =>
      updateSession(accountId, sessionId, (record) => {
        stopCharging(record, record.mode === "continuous" || (record.mode === "fixed-time" && reason === "battery-full"));
      }),

    async stopSponsoredSession(accountId, sessionId) {
      await updateSession(null, sessionId, (record) => {
        if (record.beneficiaryAccountId !== accountId) throw new SessionNotFoundError();
        stopCharging(record, record.mode !== "tap-to-extend");
      });
    },

    async listFriendSessions(accountId) {
      const records = await sessionStore.listBySponsor(accountId);
      return records
        .sort((first, second) => (second.paidUntilEpochMs ?? 0) - (first.paidUntilEpochMs ?? 0))
        .map((record) => ({
          sessionId: record.sessionId,
          boothId: record.boothId,
          boothLabel: resolveBooth(record.boothId).label,
          beneficiaryUsername: record.beneficiaryAccountId ? (usernameDirectory.findUsername(record.beneficiaryAccountId) ?? null) : null,
          assetId: record.asset.id,
          mode: record.mode,
          paidMinutes: record.paidMinutes,
          totalCharged: record.totalCharged.toString(),
          paidUntilEpochMs: record.paidUntilEpochMs,
          stopped: record.stopped,
        }));
    },

    async listSponsoredSessions(accountId) {
      const records = await sessionStore.listByBeneficiary(accountId);
      return records
        .filter((record) => !record.stopped || (record.paidUntilEpochMs ?? 0) > now())
        .sort((first, second) => (second.paidUntilEpochMs ?? 0) - (first.paidUntilEpochMs ?? 0))
        .map((record) => ({
          sessionId: record.sessionId,
          boothId: record.boothId,
          boothLabel: resolveBooth(record.boothId).label,
          sponsorUsername: usernameDirectory.findUsername(record.accountId) ?? null,
          mode: record.mode,
          requestedMinutes: record.quote.requestedMinutes,
          paidMinutes: record.paidMinutes,
          startedAtEpochMs: record.payments[0]?.settledAtEpochMs ?? null,
          paidUntilEpochMs: record.paidUntilEpochMs,
          stopped: record.stopped,
        }));
    },

    async restoreTimers() {
      const records = await sessionStore.listAll();
      const currentTime = now();
      for (const record of records) {
        if (record.paidUntilEpochMs !== null && record.paidUntilEpochMs > currentTime) {
          schedulePaidTimeTimers(record);
        } else if (
          record.channel?.state === "ready" &&
          ((record.paidUntilEpochMs !== null && record.paidUntilEpochMs <= currentTime) ||
            record.stopped ||
            record.failureMessage !== null)
        ) {
          scheduleIdleChannelClose(record);
        }
      }
    },

    async checkHealth() {
      let hubReachable = false;
      let hubPublicKey: string | undefined;
      let hubError: string | undefined;
      try {
        const identity = await merchantGateway.readIdentity();
        hubReachable = true;
        hubPublicKey = identity.publicKey;
      } catch (failure) {
        hubError = describeFailure(failure);
      }

      const boothChecks = await Promise.all(
        boothList.map(async (booth): Promise<ChargingBoothHealth> => {
          try {
            const identity = await booth.invoiceGateway.readIdentity();
            return {
              id: booth.id,
              label: booth.label,
              reachable: true,
              publicKey: identity.publicKey,
            };
          } catch (failure) {
            return {
              id: booth.id,
              label: booth.label,
              reachable: false,
              error: describeFailure(failure),
            };
          }
        }),
      );

      const allBoothsReachable = boothChecks.every((b) => b.reachable);
      return {
        reachable: hubReachable && allBoothsReachable,
        ...(hubPublicKey ? { publicKey: hubPublicKey } : {}),
        ...(hubError ? { error: hubError } : {}),
        booths: boothChecks,
      };
    },

    dispose() {
      disposed = true;
      for (const sessionId of [...paidTimeTimersBySessionId.keys()]) clearPaidTimeTimers(sessionId);
      for (const key of [...idleCloseTimersByKey.keys()]) clearIdleChannelClose(key);
    },
  };
}
