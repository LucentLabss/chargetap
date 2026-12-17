/**
 * Core ChargeTap session service and serialized background worker handling idempotency, dual verification, renewals, caps, and stops.
 */
import crypto from "node:crypto";
import type { AppConfig } from "./config.ts";
import type { ChargeTapDatabase } from "./db.ts";
import {
  FiberRpcError,
  UncertainSendError,
  type FiberClient,
  type FiberNodeHealth,
} from "./fiber/types.ts";
import type { PortController } from "./port/controller.ts";
import {
  AppError,
  type BoostDto,
  type BoostRecord,
  type ChargingMode,
  type PaymentDto,
  type PaymentKind,
  type PaymentRecord,
  type PortDto,
  type PortRecord,
  type SessionDto,
  type SessionRecord,
} from "./types.ts";

export interface StartSessionInput {
  portId: string;
  spendingLimitShannons: string;
  startKey: string;
  mode?: ChargingMode;
  initialMinutes?: number;
}

export interface StartSessionResult {
  session: SessionDto;
  created: boolean;
}

export interface ExtendSessionInput {
  minutes?: number;
  extendKey: string;
}

export interface StartBoostInput {
  operatorNote?: string;
}

export interface ChargeTapServiceDeps {
  db: ChargeTapDatabase;
  fiber: FiberClient;
  portController: PortController;
  config: AppConfig;
  now?: () => number;
}

const VALID_MODES = new Set<ChargingMode>(["fixed-time", "continuous", "tap-to-extend"]);

function parsePositiveShannons(raw: unknown, field: string): bigint {
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    throw new AppError(400, "INVALID_INPUT", `${field} must be a non-negative integer string`);
  }
  const value = BigInt(raw.trim());
  if (value <= 0n) {
    throw new AppError(400, "INVALID_INPUT", `${field} must be greater than zero`);
  }
  return value;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  return code === "SQLITE_CONSTRAINT_UNIQUE" || error.message.includes("UNIQUE constraint failed");
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

function toIsoOrNull(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function mapBoostDto(boost: BoostRecord, nowMs: number): BoostDto {
  return {
    id: boost.id,
    portId: boost.portId,
    active: boost.expiresAtMs > nowMs,
    startedAt: toIso(boost.startedAtMs),
    expiresAt: toIso(boost.expiresAtMs),
    operatorNote: boost.operatorNote,
  };
}

function mapPaymentDto(payment: PaymentRecord): PaymentDto {
  return {
    id: payment.id,
    sequenceNo: payment.sequenceNo,
    kind: payment.kind,
    minutes: payment.minutes,
    amountShannons: payment.amountShannons.toString(),
    maxFeeShannons: payment.maxFeeShannons.toString(),
    feeShannons: payment.feeShannons === null ? null : payment.feeShannons.toString(),
    paymentHash: payment.paymentHash,
    state: payment.state,
    payerStatus: payment.payerStatus,
    boothStatus: payment.boothStatus,
    errorMessage: payment.errorMessage,
    createdAt: toIso(payment.createdAtMs),
    confirmedAt: toIsoOrNull(payment.confirmedAtMs),
  };
}

export class ChargeTapService {
  private readonly db: ChargeTapDatabase;
  private readonly fiber: FiberClient;
  private readonly portController: PortController;
  private readonly config: AppConfig;
  private readonly now: () => number;

  private workerTimer: ReturnType<typeof setInterval> | null = null;
  private workQueue: Promise<void> = Promise.resolve();
  private timerTickActive: Promise<void> | null = null;

  constructor(deps: ChargeTapServiceDeps) {
    this.db = deps.db;
    this.fiber = deps.fiber;
    this.portController = deps.portController;
    this.config = deps.config;
    this.now = deps.now ?? (() => Date.now());
  }

  startWorker(): void {
    if (this.workerTimer) return;
    this.workerTimer = setInterval(() => {
      if (this.timerTickActive) return;
      this.timerTickActive = this.tick().finally(() => {
        this.timerTickActive = null;
      });
    }, this.config.workerIntervalMs);
    this.workerTimer.unref();
  }

  async stopWorker(): Promise<void> {
    if (this.workerTimer) {
      clearInterval(this.workerTimer);
      this.workerTimer = null;
    }
    await this.workQueue;
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.workQueue.then(fn, fn);
    this.workQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async health(): Promise<{
    ok: boolean;
    fiberMode: string;
    simulated: boolean;
    nodes: FiberNodeHealth[];
  }> {
    const nodes = this.fiber.healthCheck ? await this.fiber.healthCheck() : [];
    const ok = nodes.every((n) => n.reachable);
    return {
      ok,
      fiberMode: this.fiber.mode,
      simulated: this.config.portSimulated,
      nodes,
    };
  }

  listPorts(): PortDto[] {
    const nowMs = this.now();
    this.expireElapsedSessions(nowMs);
    return this.db.listPorts().map((port) => this.buildPortDto(port, nowMs));
  }

  getPort(portId: string): PortDto {
    const nowMs = this.now();
    this.expireElapsedSessions(nowMs);
    const port = this.db.getPort(portId);
    if (!port) {
      throw new AppError(404, "PORT_NOT_FOUND", `Port '${portId}' not found`);
    }
    return this.buildPortDto(port, nowMs);
  }

  private buildPortDto(port: PortRecord, nowMs: number): PortDto {
    const activeSession = this.db.getActiveSessionForPort(port.id);
    const activeBoost = this.db.getActiveBoostForPort(port.id, nowMs);
    return {
      id: port.id,
      boothId: port.boothId,
      boothLabel: port.boothLabel,
      portLabel: port.portLabel,
      available: port.enabled && activeSession === null,
      activeSessionId: activeSession?.id ?? null,
      pricePerMinuteShannons: port.pricePerMinuteShannons.toString(),
      maxFeeShannons: port.maxFeeShannons.toString(),
      simulated: port.simulated,
      enabled: port.enabled,
      activeBoost: activeBoost ? mapBoostDto(activeBoost, nowMs) : null,
    };
  }

  startSession(input: StartSessionInput): StartSessionResult {
    if (!input || typeof input !== "object") {
      throw new AppError(400, "INVALID_INPUT", "Request body must be a JSON object");
    }
    if (typeof input.portId !== "string" || !input.portId.trim()) {
      throw new AppError(400, "INVALID_INPUT", "portId is required");
    }
    if (typeof input.startKey !== "string" || !input.startKey.trim()) {
      throw new AppError(400, "INVALID_INPUT", "startKey is required");
    }

    const portId = input.portId.trim();
    const startKey = input.startKey.trim();
    const spendingLimitShannons = parsePositiveShannons(
      input.spendingLimitShannons,
      "spendingLimitShannons",
    );

    const mode: ChargingMode = input.mode ?? "continuous";
    if (!VALID_MODES.has(mode)) {
      throw new AppError(
        400,
        "INVALID_MODE",
        "mode must be 'fixed-time', 'continuous', or 'tap-to-extend'",
      );
    }

    const initialMinutes = input.initialMinutes ?? 1;
    if (!Number.isInteger(initialMinutes) || initialMinutes < 1 || initialMinutes > 60) {
      throw new AppError(
        400,
        "INVALID_INPUT",
        "initialMinutes must be an integer between 1 and 60",
      );
    }
    if (mode === "continuous" && initialMinutes !== 1) {
      throw new AppError(
        400,
        "INVALID_INPUT",
        "continuous mode buys 1 minute at a time (initialMinutes must be 1)",
      );
    }

    const nowMs = this.now();
    let created = false;
    let sessionId: string;

    try {
      sessionId = this.db.transaction(() => {
        const existingByKey = this.db.getSessionByStartKey(startKey);
        if (existingByKey) {
          if (existingByKey.portId !== portId) {
            throw new AppError(
              409,
              "START_KEY_CONFLICT",
              "startKey was already used for a different port",
            );
          }
          return existingByKey.id;
        }

        const port = this.db.getPort(portId);
        if (!port) {
          throw new AppError(404, "PORT_NOT_FOUND", `Port '${portId}' not found`);
        }
        if (!port.enabled) {
          throw new AppError(409, "PORT_DISABLED", `Port '${portId}' is currently disabled`);
        }

        const initialAmount = port.pricePerMinuteShannons * BigInt(initialMinutes);
        const minimumRequired = initialAmount + port.maxFeeShannons;
        if (spendingLimitShannons < minimumRequired) {
          throw new AppError(
            400,
            "SPENDING_LIMIT_TOO_LOW",
            `spendingLimitShannons must cover at least ${minimumRequired.toString()} shannons (rate + max fee)`,
            { minimumRequiredShannons: minimumRequired.toString() },
          );
        }

        // Expire any stale active session on this port before checking occupancy.
        const currentActive = this.db.getActiveSessionForPort(portId);
        if (currentActive) {
          this.expireSingleSessionIfElapsed(currentActive, nowMs);
        }

        const stillActive = this.db.getActiveSessionForPort(portId);
        if (stillActive) {
          throw new AppError(409, "PORT_BUSY", `Port '${portId}' is currently in use`, {
            activeSessionId: stillActive.id,
          });
        }

        const id = crypto.randomUUID();
        this.db.createSession({
          id,
          portId: port.id,
          startKey,
          mode,
          initialMinutes,
          status: "paying",
          pricePerMinuteShannons: port.pricePerMinuteShannons,
          maxFeeShannons: port.maxFeeShannons,
          spendingLimitShannons,
          totalSpentShannons: 0n,
          paidUntilMs: null,
          paymentError: null,
          endReason: null,
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
          stoppedAtMs: null,
          endedAtMs: null,
        });
        created = true;
        return id;
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const existingByKey = this.db.getSessionByStartKey(startKey);
        if (existingByKey && existingByKey.portId === portId) {
          return { session: this.getSession(existingByKey.id), created: false };
        }
        throw new AppError(409, "PORT_BUSY", `Port '${portId}' is currently in use`);
      }
      throw error;
    }

    if (created && this.workerTimer !== null) {
      void this.tick();
    }

    return {
      session: this.getSession(sessionId),
      created,
    };
  }

  getSession(sessionId: string): SessionDto {
    const nowMs = this.now();
    const session = this.db.getSessionById(sessionId);
    if (!session) {
      throw new AppError(404, "SESSION_NOT_FOUND", `Session '${sessionId}' not found`);
    }

    this.db.transaction(() => {
      const fresh = this.db.getSessionById(sessionId);
      if (fresh) {
        this.expireSingleSessionIfElapsed(fresh, nowMs);
      }
    });

    return this.buildSessionDto(sessionId, nowMs);
  }

  stopSession(sessionId: string): SessionDto {
    const nowMs = this.now();
    this.db.transaction(() => {
      const session = this.db.getSessionById(sessionId);
      if (!session) {
        throw new AppError(404, "SESSION_NOT_FOUND", `Session '${sessionId}' not found`);
      }

      this.expireSingleSessionIfElapsed(session, nowMs);
      const fresh = this.db.getSessionById(sessionId);
      if (!fresh) return;

      if (fresh.status === "ended" || fresh.status === "failed") {
        return;
      }

      const activePayment = this.db.getActivePaymentForSession(sessionId);
      if (activePayment && activePayment.state === "invoice_created") {
        this.db.updatePayment(activePayment.id, {
          state: "failed",
          errorMessage: "Session stopped before payment was sent",
          updatedAtMs: nowMs,
        });
      }

      const remainingActivePayment = this.db.getActivePaymentForSession(sessionId);
      if (fresh.paidUntilMs === null && !remainingActivePayment) {
        this.db.updateSession(sessionId, {
          status: "ended",
          endReason: "stopped",
          stoppedAtMs: fresh.stoppedAtMs ?? nowMs,
          endedAtMs: nowMs,
          updatedAtMs: nowMs,
        });
        return;
      }

      this.db.updateSession(sessionId, {
        status: "stopping",
        endReason: fresh.endReason ?? "stopped",
        stoppedAtMs: fresh.stoppedAtMs ?? nowMs,
        updatedAtMs: nowMs,
      });
    });

    return this.buildSessionDto(sessionId, nowMs);
  }

  async extendSession(sessionId: string, input: ExtendSessionInput): Promise<SessionDto> {
    if (!input || typeof input !== "object") {
      throw new AppError(400, "INVALID_INPUT", "Request body must be a JSON object");
    }
    if (typeof input.extendKey !== "string" || !input.extendKey.trim()) {
      throw new AppError(400, "INVALID_INPUT", "extendKey is required");
    }
    const extendKey = input.extendKey.trim();
    const minutes = input.minutes ?? 1;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
      throw new AppError(400, "INVALID_INPUT", "minutes must be an integer between 1 and 60");
    }

    return this.runSerialized(async () => {
      const nowMs = this.now();

      const existingByKey = this.db.getPaymentByExtendKey(extendKey);
      if (existingByKey) {
        if (existingByKey.sessionId !== sessionId) {
          throw new AppError(
            409,
            "EXTEND_KEY_CONFLICT",
            "extendKey was already used on a different session",
          );
        }
        return this.buildSessionDto(sessionId, nowMs);
      }

      const port = this.db.transaction(() => {
        const session = this.db.getSessionById(sessionId);
        if (!session) {
          throw new AppError(404, "SESSION_NOT_FOUND", `Session '${sessionId}' not found`);
        }
        this.expireSingleSessionIfElapsed(session, nowMs);
        const fresh = this.db.getSessionById(sessionId);
        if (!fresh) {
          throw new AppError(404, "SESSION_NOT_FOUND", `Session '${sessionId}' not found`);
        }
        if (fresh.mode !== "tap-to-extend") {
          throw new AppError(
            400,
            "MODE_NOT_EXTENDABLE",
            `Manual extension is only allowed in 'tap-to-extend' mode (current mode: '${fresh.mode}')`,
          );
        }
        if (fresh.status !== "charging") {
          throw new AppError(
            409,
            "SESSION_NOT_CHARGING",
            `Cannot extend session in status '${fresh.status}'`,
          );
        }
        const activePayment = this.db.getActivePaymentForSession(sessionId);
        if (activePayment) {
          throw new AppError(
            409,
            "PAYMENT_IN_FLIGHT",
            "Another payment is already in flight for this session",
          );
        }
        const extensionAmount = fresh.pricePerMinuteShannons * BigInt(minutes);
        if (
          fresh.totalSpentShannons + extensionAmount + fresh.maxFeeShannons >
          fresh.spendingLimitShannons
        ) {
          throw new AppError(
            400,
            "SPENDING_LIMIT_REACHED",
            "Extending would exceed the session spending limit including routing fee headroom",
          );
        }
        const portRecord = this.db.getPort(fresh.portId);
        if (!portRecord) {
          throw new AppError(404, "PORT_NOT_FOUND", `Port '${fresh.portId}' not found`);
        }
        return { session: fresh, port: portRecord, extensionAmount };
      });

      await this.initiatePayment({
        session: port.session,
        port: port.port,
        kind: "extension",
        minutes,
        amountShannons: port.extensionAmount,
        extendKey,
      });

      return this.buildSessionDto(sessionId, this.now());
    });
  }

  startFreeBoost(portId: string, input: StartBoostInput = {}): BoostDto {
    const nowMs = this.now();
    const boost = this.db.transaction(() => {
      const port = this.db.getPort(portId);
      if (!port) {
        throw new AppError(404, "PORT_NOT_FOUND", `Port '${portId}' not found`);
      }

      const activeSession = this.db.getActiveSessionForPort(portId);
      if (activeSession) {
        this.expireSingleSessionIfElapsed(activeSession, nowMs);
      }
      if (this.db.getActiveSessionForPort(portId)) {
        throw new AppError(
          409,
          "PORT_BUSY",
          `Cannot start free boost while port '${portId}' has an active paid session`,
        );
      }

      const record: BoostRecord = {
        id: crypto.randomUUID(),
        portId,
        startedAtMs: nowMs,
        expiresAtMs: nowMs + this.config.boostDurationMs,
        operatorNote:
          typeof input.operatorNote === "string" && input.operatorNote.trim()
            ? input.operatorNote.trim()
            : null,
      };
      this.db.createBoost(record);
      return record;
    });

    return mapBoostDto(boost, nowMs);
  }

  async tick(): Promise<void> {
    return this.runSerialized(async () => {
      const nowMs = this.now();

      // Step A: Switch off any charging/stopping sessions whose paid time has elapsed.
      this.expireElapsedSessions(nowMs);

      // Step B: Reconcile all invoice_created and in_flight payments (including after Stop/expiry).
      const pendingPayments = this.db.listPendingPayments();
      for (const payment of pendingPayments) {
        await this.reconcilePendingPayment(payment);
      }

      // Step C: Initiate initial payments and continuous renewals.
      const activeSessions = this.db.listSessionsNeedingWork();
      for (const session of activeSessions) {
        const fresh = this.db.getSessionById(session.id);
        if (!fresh) continue;

        if (fresh.status === "paying") {
          const existingPayments = this.db.listPaymentsForSession(fresh.id);
          if (existingPayments.length === 0) {
            await this.initiateInitialPayment(fresh);
          }
          continue;
        }

        if (fresh.status === "charging" && fresh.mode === "continuous") {
          await this.maybeInitiateRenewal(fresh);
        }
      }

      // Final expiry check after reconciliations in case time advanced during RPC calls.
      this.expireElapsedSessions(this.now());
    });
  }

  private expireElapsedSessions(nowMs: number): void {
    this.db.transaction(() => {
      const sessions = this.db.listSessionsNeedingWork();
      for (const session of sessions) {
        this.expireSingleSessionIfElapsed(session, nowMs);
      }
    });
  }

  private expireSingleSessionIfElapsed(session: SessionRecord, nowMs: number): void {
    if (session.status !== "charging" && session.status !== "stopping") return;
    if (session.paidUntilMs === null || session.paidUntilMs > nowMs) return;

    const activePayment = this.db.getActivePaymentForSession(session.id);
    let endReason = session.endReason;
    if (!endReason) {
      if (session.status === "stopping") {
        endReason = "stopped";
      } else if (activePayment) {
        endReason = "expired_while_payment_pending";
      } else if (session.mode === "fixed-time") {
        endReason = "fixed_time_completed";
      } else {
        endReason = "expired";
      }
    }

    this.db.updateSession(session.id, {
      status: "ended",
      endReason,
      endedAtMs: session.endedAtMs ?? nowMs,
      updatedAtMs: nowMs,
    });
  }

  private async initiateInitialPayment(session: SessionRecord): Promise<void> {
    const port = this.db.getPort(session.portId);
    if (!port) return;

    const amountShannons = session.pricePerMinuteShannons * BigInt(session.initialMinutes);
    if (amountShannons + session.maxFeeShannons > session.spendingLimitShannons) {
      const nowMs = this.now();
      this.db.updateSession(session.id, {
        status: "failed",
        paymentError: "Initial payment exceeds spending limit",
        endReason: "spending_limit_reached",
        endedAtMs: nowMs,
        updatedAtMs: nowMs,
      });
      return;
    }

    await this.initiatePayment({
      session,
      port,
      kind: "initial",
      minutes: session.initialMinutes,
      amountShannons,
      extendKey: null,
    });
  }

  private async maybeInitiateRenewal(session: SessionRecord): Promise<void> {
    const nowMs = this.now();
    if (session.paidUntilMs === null || session.paidUntilMs <= nowMs) return;
    if (session.paidUntilMs - nowMs > this.config.renewalLeadMs) return;
    if (this.db.getActivePaymentForSession(session.id)) return;

    const nextAmount = session.pricePerMinuteShannons;
    if (
      session.totalSpentShannons + nextAmount + session.maxFeeShannons >
      session.spendingLimitShannons
    ) {
      if (session.endReason !== "spending_limit_reached") {
        this.db.updateSession(session.id, {
          endReason: "spending_limit_reached",
          updatedAtMs: nowMs,
        });
      }
      return;
    }

    const port = this.db.getPort(session.portId);
    if (!port) return;

    await this.initiatePayment({
      session,
      port,
      kind: "renewal",
      minutes: 1,
      amountShannons: nextAmount,
      extendKey: null,
    });
  }

  private async initiatePayment(params: {
    session: SessionRecord;
    port: PortRecord;
    kind: PaymentKind;
    minutes: number;
    amountShannons: bigint;
    extendKey: string | null;
  }): Promise<void> {
    const { session, port, kind, minutes, amountShannons, extendKey } = params;
    const sequenceNo = this.db.getNextSequenceNo(session.id);

    let invoiceAddress: string;
    let paymentHash: string;
    try {
      const invoice = await this.fiber.newInvoice({
        boothId: port.boothId,
        amountShannons,
        description: `ChargeTap ${port.id} session ${session.id} #${sequenceNo}`,
        expirySeconds: this.config.invoiceExpirySeconds,
      });
      invoiceAddress = invoice.invoiceAddress;
      paymentHash = invoice.paymentHash;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const nowMs = this.now();
      this.db.transaction(() => {
        const fresh = this.db.getSessionById(session.id);
        if (!fresh) return;
        if (fresh.status === "paying") {
          this.db.updateSession(fresh.id, {
            status: "failed",
            paymentError: message,
            endReason: "initial_payment_failed",
            endedAtMs: nowMs,
            updatedAtMs: nowMs,
          });
        } else {
          this.db.updateSession(fresh.id, {
            paymentError: message,
            updatedAtMs: nowMs,
          });
        }
      });
      return;
    }

    const createdAtMs = this.now();
    const payment: PaymentRecord = {
      id: crypto.randomUUID(),
      sessionId: session.id,
      sequenceNo,
      kind,
      extendKey,
      minutes,
      amountShannons,
      maxFeeShannons: session.maxFeeShannons,
      feeShannons: null,
      invoiceAddress,
      paymentHash,
      state: "invoice_created",
      payerStatus: null,
      boothStatus: "Open",
      errorMessage: null,
      creditedAtMs: null,
      createdAtMs,
      updatedAtMs: createdAtMs,
      confirmedAtMs: null,
    };

    try {
      this.db.transaction(() => {
        const fresh = this.db.getSessionById(session.id);
        if (!fresh) {
          throw new AppError(404, "SESSION_NOT_FOUND", "Session vanished");
        }
        if (fresh.status !== "paying" && fresh.status !== "charging") {
          throw new AppError(409, "SESSION_STOPPED", "Session is no longer accepting payments");
        }
        if (this.db.getActivePaymentForSession(session.id)) {
          throw new AppError(409, "PAYMENT_IN_FLIGHT", "Payment already in flight");
        }
        this.db.insertPayment(payment);
      });
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 409) {
        return;
      }
      if (isUniqueConstraintError(error)) {
        return;
      }
      throw error;
    }

    await this.dispatchSendPayment(payment);
  }

  private async dispatchSendPayment(payment: PaymentRecord): Promise<void> {
    const freshSession = this.db.getSessionById(payment.sessionId);
    if (!freshSession) return;

    if (
      freshSession.status === "stopping" ||
      freshSession.status === "ended" ||
      freshSession.status === "failed"
    ) {
      const nowMs = this.now();
      this.db.transaction(() => {
        this.db.updatePayment(payment.id, {
          state: "failed",
          errorMessage: "Session stopped before payment was sent",
          updatedAtMs: nowMs,
        });
        if (freshSession.status === "stopping" && freshSession.paidUntilMs === null) {
          this.db.updateSession(freshSession.id, {
            status: "ended",
            endReason: "stopped",
            endedAtMs: nowMs,
            updatedAtMs: nowMs,
          });
        }
      });
      return;
    }

    try {
      const sendRes = await this.fiber.sendPayment({
        invoiceAddress: payment.invoiceAddress,
        paymentHash: payment.paymentHash,
        maxFeeShannons: payment.maxFeeShannons,
      });

      const nowMs = this.now();
      if (sendRes.status === "Failed") {
        this.handlePaymentFailure(
          payment.id,
          sendRes.failedError || "Payment failed during send_payment",
          "Failed",
          payment.boothStatus,
          nowMs,
        );
        return;
      }

      this.db.updatePayment(payment.id, {
        state: "in_flight",
        payerStatus: sendRes.status,
        feeShannons: sendRes.feeShannons,
        updatedAtMs: nowMs,
      });

      if (sendRes.status === "Success") {
        const refreshed = this.db.getPaymentById(payment.id);
        if (refreshed) {
          await this.checkConfirmation(refreshed);
        }
      }
    } catch (error) {
      const nowMs = this.now();
      if (error instanceof UncertainSendError) {
        this.db.updatePayment(payment.id, {
          state: "in_flight",
          payerStatus: "Inflight",
          errorMessage: "Send uncertain; tracking by payment hash",
          updatedAtMs: nowMs,
        });
        return;
      }
      const message =
        error instanceof FiberRpcError || error instanceof Error ? error.message : String(error);
      this.handlePaymentFailure(payment.id, message, "Failed", payment.boothStatus, nowMs);
    }
  }

  private async reconcilePendingPayment(payment: PaymentRecord): Promise<void> {
    if (payment.state === "invoice_created") {
      await this.dispatchSendPayment(payment);
      return;
    }

    if (payment.state === "in_flight") {
      await this.checkConfirmation(payment);
    }
  }

  private async checkConfirmation(payment: PaymentRecord): Promise<void> {
    const session = this.db.getSessionById(payment.sessionId);
    if (!session) return;
    const port = this.db.getPort(session.portId);
    if (!port) return;

    let payerRes: {
      status: PaymentRecord["payerStatus"];
      feeShannons: bigint | null;
      failedError: string | null;
    } | null = null;
    let invoiceRes: { status: PaymentRecord["boothStatus"] } | null = null;

    try {
      payerRes = await this.fiber.getPayment({ paymentHash: payment.paymentHash });
    } catch {
      // Transient lookup error or send_payment never reached payer; check booth invoice status next.
    }

    try {
      invoiceRes = await this.fiber.getInvoice({
        boothId: port.boothId,
        paymentHash: payment.paymentHash,
      });
    } catch {
      // Transient booth lookup error; retry on next worker tick.
    }

    const nowMs = this.now();
    const payerStatus = payerRes?.status ?? payment.payerStatus;
    const boothStatus = invoiceRes?.status ?? payment.boothStatus;
    const feeShannons = payerRes?.feeShannons ?? payment.feeShannons;

    if (
      payerStatus === "Failed" ||
      boothStatus === "Cancelled" ||
      boothStatus === "Expired"
    ) {
      const reason =
        payerRes?.failedError ||
        (boothStatus === "Expired"
          ? "Booth invoice expired before settlement"
          : boothStatus === "Cancelled"
            ? "Booth invoice was cancelled"
            : "Fiber payment failed");
      this.handlePaymentFailure(payment.id, reason, payerStatus, boothStatus, nowMs);
      return;
    }

    if (payerStatus === "Success" && boothStatus === "Paid") {
      let grantDeadlineMs: number | null = null;

      this.db.transaction(() => {
        const freshPayment = this.db.getPaymentById(payment.id);
        const freshSession = this.db.getSessionById(payment.sessionId);
        if (!freshPayment || !freshSession) return;
        if (freshPayment.creditedAtMs !== null) return;

        // Re-check expiry right before crediting so an expired session never receives late time.
        this.expireSingleSessionIfElapsed(freshSession, nowMs);
        const postExpirySession = this.db.getSessionById(payment.sessionId);
        if (!postExpirySession) return;

        const actualFee = feeShannons ?? 0n;
        const spendDelta = freshPayment.amountShannons + actualFee;

        if (
          postExpirySession.status === "stopping" ||
          postExpirySession.status === "ended" ||
          postExpirySession.status === "failed"
        ) {
          this.db.updatePayment(freshPayment.id, {
            state: "settled_after_stop",
            payerStatus,
            boothStatus,
            feeShannons: actualFee,
            errorMessage: null,
            creditedAtMs: nowMs,
            confirmedAtMs: nowMs,
            updatedAtMs: nowMs,
          });
          this.db.updateSession(postExpirySession.id, {
            totalSpentShannons: postExpirySession.totalSpentShannons + spendDelta,
            updatedAtMs: nowMs,
          });
          if (postExpirySession.status === "stopping" && postExpirySession.paidUntilMs === null) {
            this.db.updateSession(postExpirySession.id, {
              status: "ended",
              endReason: postExpirySession.endReason ?? "stopped",
              endedAtMs: nowMs,
              updatedAtMs: nowMs,
            });
          }
          return;
        }

        const baseMs = Math.max(nowMs, postExpirySession.paidUntilMs ?? 0);
        const newPaidUntilMs = baseMs + freshPayment.minutes * this.config.minuteDurationMs;

        this.db.updatePayment(freshPayment.id, {
          state: "confirmed",
          payerStatus,
          boothStatus,
          feeShannons: actualFee,
          errorMessage: null,
          creditedAtMs: nowMs,
          confirmedAtMs: nowMs,
          updatedAtMs: nowMs,
        });
        this.db.updateSession(postExpirySession.id, {
          status: "charging",
          paidUntilMs: newPaidUntilMs,
          totalSpentShannons: postExpirySession.totalSpentShannons + spendDelta,
          paymentError: null,
          updatedAtMs: nowMs,
        });

        grantDeadlineMs = newPaidUntilMs;
      });

      if (grantDeadlineMs !== null) {
        this.portController.grantPower(port.id, grantDeadlineMs);
      }
      return;
    }

    this.db.updatePayment(payment.id, {
      payerStatus,
      boothStatus,
      feeShannons,
      updatedAtMs: nowMs,
    });
  }

  private handlePaymentFailure(
    paymentId: string,
    reason: string,
    payerStatus: PaymentRecord["payerStatus"],
    boothStatus: PaymentRecord["boothStatus"],
    nowMs: number,
  ): void {
    this.db.transaction(() => {
      const payment = this.db.getPaymentById(paymentId);
      if (!payment || payment.creditedAtMs !== null) return;
      if (payment.state === "failed" || payment.state === "confirmed" || payment.state === "settled_after_stop") {
        return;
      }

      this.db.updatePayment(payment.id, {
        state: "failed",
        payerStatus,
        boothStatus,
        errorMessage: reason,
        updatedAtMs: nowMs,
      });

      const session = this.db.getSessionById(payment.sessionId);
      if (!session) return;

      if (session.status === "paying") {
        this.db.updateSession(session.id, {
          status: "failed",
          paymentError: reason,
          endReason: "initial_payment_failed",
          endedAtMs: nowMs,
          updatedAtMs: nowMs,
        });
      } else if (session.status === "stopping" && session.paidUntilMs === null) {
        this.db.updateSession(session.id, {
          status: "ended",
          paymentError: reason,
          endReason: session.endReason ?? "stopped",
          endedAtMs: nowMs,
          updatedAtMs: nowMs,
        });
      } else {
        this.db.updateSession(session.id, {
          paymentError: reason,
          updatedAtMs: nowMs,
        });
      }
    });
  }

  private buildSessionDto(sessionId: string, nowMs: number): SessionDto {
    const session = this.db.getSessionById(sessionId);
    if (!session) {
      throw new AppError(404, "SESSION_NOT_FOUND", `Session '${sessionId}' not found`);
    }
    const port = this.db.getPort(session.portId);
    if (!port) {
      throw new AppError(404, "PORT_NOT_FOUND", `Port '${session.portId}' not found`);
    }
    const payments = this.db.listPaymentsForSession(sessionId);
    const activePayment = payments.find(
      (p) => p.state === "invoice_created" || p.state === "in_flight",
    );
    const remainingBudget =
      session.spendingLimitShannons > session.totalSpentShannons
        ? session.spendingLimitShannons - session.totalSpentShannons
        : 0n;
    const portOn = session.paidUntilMs !== null && session.paidUntilMs > nowMs;

    return {
      id: session.id,
      portId: session.portId,
      boothId: port.boothId,
      boothLabel: port.boothLabel,
      portLabel: port.portLabel,
      startKey: session.startKey,
      mode: session.mode,
      initialMinutes: session.initialMinutes,
      status: session.status,
      portOn,
      stopped:
        session.status === "stopping" ||
        session.status === "ended" ||
        session.stoppedAtMs !== null,
      renewalPending: activePayment !== undefined,
      pricePerMinuteShannons: session.pricePerMinuteShannons.toString(),
      maxFeeShannons: session.maxFeeShannons.toString(),
      spendingLimitShannons: session.spendingLimitShannons.toString(),
      totalSpentShannons: session.totalSpentShannons.toString(),
      remainingBudgetShannons: remainingBudget.toString(),
      paidUntil: toIsoOrNull(session.paidUntilMs),
      paymentError: session.paymentError,
      endReason: session.endReason,
      simulated: port.simulated,
      fiberMode: this.fiber.mode,
      serverTime: toIso(nowMs),
      createdAt: toIso(session.createdAtMs),
      updatedAt: toIso(session.updatedAtMs),
      stoppedAt: toIsoOrNull(session.stoppedAtMs),
      endedAt: toIsoOrNull(session.endedAtMs),
      payments: payments.map(mapPaymentDto),
    };
  }
}
