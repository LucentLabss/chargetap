/**
 * SQLite persistence layer (ports, sessions, payments, boosts) using node:sqlite with WAL mode and transactional guards.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  BoostRecord,
  ChargingMode,
  FiberInvoiceStatus,
  FiberPaymentStatus,
  PaymentKind,
  PaymentRecord,
  PaymentState,
  PortRecord,
  PortSeedConfig,
  SessionRecord,
  SessionStatus,
} from "./types.ts";

type SqlRow = Record<string, unknown>;

function toBigInt(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(value);
  if (typeof value === "string") return BigInt(value);
  throw new Error(`Expected integer for ${field}, got ${typeof value}`);
}

function toNullableBigInt(value: unknown, field: string): bigint | null {
  if (value === null || value === undefined) return null;
  return toBigInt(value, field);
}

function toNumber(value: unknown, field: string): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  throw new Error(`Expected number for ${field}, got ${typeof value}`);
}

function toNullableNumber(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  return toNumber(value, field);
}

function toStringVal(value: unknown, field: string): string {
  if (typeof value === "string") return value;
  throw new Error(`Expected string for ${field}, got ${typeof value}`);
}

function toNullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return toStringVal(value, field);
}

function toBool(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value !== 0n;
  if (typeof value === "number") return value !== 0;
  return Boolean(value);
}

function mapPort(row: SqlRow): PortRecord {
  return {
    id: toStringVal(row.id, "id"),
    boothId: toStringVal(row.booth_id, "booth_id"),
    boothLabel: toStringVal(row.booth_label, "booth_label"),
    portLabel: toStringVal(row.port_label, "port_label"),
    pricePerMinuteShannons: toBigInt(row.price_per_minute_shannons, "price_per_minute_shannons"),
    maxFeeShannons: toBigInt(row.max_fee_shannons, "max_fee_shannons"),
    rpcUrl: toStringVal(row.rpc_url, "rpc_url"),
    simulated: toBool(row.simulated),
    enabled: toBool(row.enabled),
  };
}

function mapSession(row: SqlRow): SessionRecord {
  return {
    id: toStringVal(row.id, "id"),
    portId: toStringVal(row.port_id, "port_id"),
    startKey: toStringVal(row.start_key, "start_key"),
    mode: toStringVal(row.mode, "mode") as ChargingMode,
    initialMinutes: toNumber(row.initial_minutes, "initial_minutes"),
    status: toStringVal(row.status, "status") as SessionStatus,
    pricePerMinuteShannons: toBigInt(row.price_per_minute_shannons, "price_per_minute_shannons"),
    maxFeeShannons: toBigInt(row.max_fee_shannons, "max_fee_shannons"),
    spendingLimitShannons: toBigInt(row.spending_limit_shannons, "spending_limit_shannons"),
    totalSpentShannons: toBigInt(row.total_spent_shannons, "total_spent_shannons"),
    paidUntilMs: toNullableNumber(row.paid_until_ms, "paid_until_ms"),
    paymentError: toNullableString(row.payment_error, "payment_error"),
    endReason: toNullableString(row.end_reason, "end_reason"),
    createdAtMs: toNumber(row.created_at_ms, "created_at_ms"),
    updatedAtMs: toNumber(row.updated_at_ms, "updated_at_ms"),
    stoppedAtMs: toNullableNumber(row.stopped_at_ms, "stopped_at_ms"),
    endedAtMs: toNullableNumber(row.ended_at_ms, "ended_at_ms"),
  };
}

function mapPayment(row: SqlRow): PaymentRecord {
  return {
    id: toStringVal(row.id, "id"),
    sessionId: toStringVal(row.session_id, "session_id"),
    sequenceNo: toNumber(row.sequence_no, "sequence_no"),
    kind: toStringVal(row.kind, "kind") as PaymentKind,
    extendKey: toNullableString(row.extend_key, "extend_key"),
    minutes: toNumber(row.minutes, "minutes"),
    amountShannons: toBigInt(row.amount_shannons, "amount_shannons"),
    maxFeeShannons: toBigInt(row.max_fee_shannons, "max_fee_shannons"),
    feeShannons: toNullableBigInt(row.fee_shannons, "fee_shannons"),
    invoiceAddress: toStringVal(row.invoice_address, "invoice_address"),
    paymentHash: toStringVal(row.payment_hash, "payment_hash"),
    state: toStringVal(row.state, "state") as PaymentState,
    payerStatus: toNullableString(row.payer_status, "payer_status") as FiberPaymentStatus | null,
    boothStatus: toNullableString(row.booth_status, "booth_status") as FiberInvoiceStatus | null,
    errorMessage: toNullableString(row.error_message, "error_message"),
    creditedAtMs: toNullableNumber(row.credited_at_ms, "credited_at_ms"),
    createdAtMs: toNumber(row.created_at_ms, "created_at_ms"),
    updatedAtMs: toNumber(row.updated_at_ms, "updated_at_ms"),
    confirmedAtMs: toNullableNumber(row.confirmed_at_ms, "confirmed_at_ms"),
  };
}

function mapBoost(row: SqlRow): BoostRecord {
  return {
    id: toStringVal(row.id, "id"),
    portId: toStringVal(row.port_id, "port_id"),
    startedAtMs: toNumber(row.started_at_ms, "started_at_ms"),
    expiresAtMs: toNumber(row.expires_at_ms, "expires_at_ms"),
    operatorNote: toNullableString(row.operator_note, "operator_note"),
  };
}

export class ChargeTapDatabase {
  private readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  getConnection(): DatabaseSync {
    return this.db;
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ports (
        id TEXT PRIMARY KEY,
        booth_id TEXT NOT NULL,
        booth_label TEXT NOT NULL,
        port_label TEXT NOT NULL,
        price_per_minute_shannons INTEGER NOT NULL,
        max_fee_shannons INTEGER NOT NULL,
        rpc_url TEXT NOT NULL,
        simulated INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        port_id TEXT NOT NULL REFERENCES ports(id),
        start_key TEXT NOT NULL UNIQUE,
        mode TEXT NOT NULL CHECK (mode IN ('fixed-time', 'continuous', 'tap-to-extend')),
        initial_minutes INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('paying', 'charging', 'stopping', 'ended', 'failed')),
        price_per_minute_shannons INTEGER NOT NULL,
        max_fee_shannons INTEGER NOT NULL,
        spending_limit_shannons INTEGER NOT NULL,
        total_spent_shannons INTEGER NOT NULL DEFAULT 0,
        paid_until_ms INTEGER,
        payment_error TEXT,
        end_reason TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        stopped_at_ms INTEGER,
        ended_at_ms INTEGER
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_one_active_per_port
        ON sessions(port_id)
        WHERE status IN ('paying', 'charging', 'stopping');

      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id),
        sequence_no INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('initial', 'renewal', 'extension')),
        extend_key TEXT UNIQUE,
        minutes INTEGER NOT NULL,
        amount_shannons INTEGER NOT NULL,
        max_fee_shannons INTEGER NOT NULL,
        fee_shannons INTEGER,
        invoice_address TEXT NOT NULL,
        payment_hash TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK (state IN ('invoice_created', 'in_flight', 'confirmed', 'failed', 'settled_after_stop')),
        payer_status TEXT,
        booth_status TEXT,
        error_message TEXT,
        credited_at_ms INTEGER,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        confirmed_at_ms INTEGER
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_one_inflight_per_session
        ON payments(session_id)
        WHERE state IN ('invoice_created', 'in_flight');

      CREATE INDEX IF NOT EXISTS idx_payments_session_seq
        ON payments(session_id, sequence_no);

      CREATE TABLE IF NOT EXISTS boosts (
        id TEXT PRIMARY KEY,
        port_id TEXT NOT NULL REFERENCES ports(id),
        started_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        operator_note TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_boosts_port_expiry
        ON boosts(port_id, expires_at_ms);
    `);
  }

  private queryAll(sql: string, ...params: SQLInputValue[]): SqlRow[] {
    const stmt = this.db.prepare(sql);
    stmt.setReadBigInts(true);
    return stmt.all(...params) as SqlRow[];
  }

  private queryOne(sql: string, ...params: SQLInputValue[]): SqlRow | null {
    const stmt = this.db.prepare(sql);
    stmt.setReadBigInts(true);
    const row = stmt.get(...params) as SqlRow | undefined;
    return row ?? null;
  }

  transaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      return fn();
    }
    this.db.exec("BEGIN IMMEDIATE;");
    this.txDepth += 1;
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure if transaction was already closed.
      }
      throw error;
    } finally {
      this.txDepth -= 1;
    }
  }

  seedPorts(ports: PortSeedConfig[]): void {
    this.transaction(() => {
      const upsert = this.db.prepare(`
        INSERT INTO ports (
          id, booth_id, booth_label, port_label,
          price_per_minute_shannons, max_fee_shannons, rpc_url, simulated, enabled
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          booth_id = excluded.booth_id,
          booth_label = excluded.booth_label,
          port_label = excluded.port_label,
          price_per_minute_shannons = excluded.price_per_minute_shannons,
          max_fee_shannons = excluded.max_fee_shannons,
          rpc_url = excluded.rpc_url,
          simulated = excluded.simulated,
          enabled = excluded.enabled
      `);
      for (const port of ports) {
        upsert.run(
          port.id,
          port.boothId,
          port.boothLabel,
          port.portLabel,
          port.pricePerMinuteShannons,
          port.maxFeeShannons,
          port.rpcUrl,
          port.simulated ? 1 : 0,
          port.enabled ? 1 : 0,
        );
      }
    });
  }

  listPorts(): PortRecord[] {
    return this.queryAll("SELECT * FROM ports ORDER BY id ASC").map(mapPort);
  }

  getPort(portId: string): PortRecord | null {
    const row = this.queryOne("SELECT * FROM ports WHERE id = ?", portId);
    return row ? mapPort(row) : null;
  }

  getActiveSessionForPort(portId: string): SessionRecord | null {
    const row = this.queryOne(
      "SELECT * FROM sessions WHERE port_id = ? AND status IN ('paying', 'charging', 'stopping') LIMIT 1",
      portId,
    );
    return row ? mapSession(row) : null;
  }

  getSessionById(sessionId: string): SessionRecord | null {
    const row = this.queryOne("SELECT * FROM sessions WHERE id = ?", sessionId);
    return row ? mapSession(row) : null;
  }

  getSessionByStartKey(startKey: string): SessionRecord | null {
    const row = this.queryOne("SELECT * FROM sessions WHERE start_key = ?", startKey);
    return row ? mapSession(row) : null;
  }

  createSession(session: SessionRecord): void {
    this.db
      .prepare(`
        INSERT INTO sessions (
          id, port_id, start_key, mode, initial_minutes, status,
          price_per_minute_shannons, max_fee_shannons, spending_limit_shannons,
          total_spent_shannons, paid_until_ms, payment_error, end_reason,
          created_at_ms, updated_at_ms, stopped_at_ms, ended_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        session.id,
        session.portId,
        session.startKey,
        session.mode,
        session.initialMinutes,
        session.status,
        session.pricePerMinuteShannons,
        session.maxFeeShannons,
        session.spendingLimitShannons,
        session.totalSpentShannons,
        session.paidUntilMs,
        session.paymentError,
        session.endReason,
        session.createdAtMs,
        session.updatedAtMs,
        session.stoppedAtMs,
        session.endedAtMs,
      );
  }

  updateSession(
    sessionId: string,
    patch: Partial<{
      status: SessionStatus;
      totalSpentShannons: bigint;
      paidUntilMs: number | null;
      paymentError: string | null;
      endReason: string | null;
      updatedAtMs: number;
      stoppedAtMs: number | null;
      endedAtMs: number | null;
    }>,
  ): void {
    const clauses: string[] = [];
    const values: SQLInputValue[] = [];

    if (patch.status !== undefined) {
      clauses.push("status = ?");
      values.push(patch.status);
    }
    if (patch.totalSpentShannons !== undefined) {
      clauses.push("total_spent_shannons = ?");
      values.push(patch.totalSpentShannons);
    }
    if (patch.paidUntilMs !== undefined) {
      clauses.push("paid_until_ms = ?");
      values.push(patch.paidUntilMs);
    }
    if (patch.paymentError !== undefined) {
      clauses.push("payment_error = ?");
      values.push(patch.paymentError);
    }
    if (patch.endReason !== undefined) {
      clauses.push("end_reason = ?");
      values.push(patch.endReason);
    }
    if (patch.updatedAtMs !== undefined) {
      clauses.push("updated_at_ms = ?");
      values.push(patch.updatedAtMs);
    }
    if (patch.stoppedAtMs !== undefined) {
      clauses.push("stopped_at_ms = ?");
      values.push(patch.stoppedAtMs);
    }
    if (patch.endedAtMs !== undefined) {
      clauses.push("ended_at_ms = ?");
      values.push(patch.endedAtMs);
    }

    if (clauses.length === 0) return;
    values.push(sessionId);
    this.db.prepare(`UPDATE sessions SET ${clauses.join(", ")} WHERE id = ?`).run(...values);
  }

  listSessionsNeedingWork(): SessionRecord[] {
    return this.queryAll(
      "SELECT * FROM sessions WHERE status IN ('paying', 'charging', 'stopping') ORDER BY created_at_ms ASC",
    ).map(mapSession);
  }

  listPaymentsForSession(sessionId: string): PaymentRecord[] {
    return this.queryAll(
      "SELECT * FROM payments WHERE session_id = ? ORDER BY sequence_no ASC",
      sessionId,
    ).map(mapPayment);
  }

  getActivePaymentForSession(sessionId: string): PaymentRecord | null {
    const row = this.queryOne(
      "SELECT * FROM payments WHERE session_id = ? AND state IN ('invoice_created', 'in_flight') LIMIT 1",
      sessionId,
    );
    return row ? mapPayment(row) : null;
  }

  getPaymentById(paymentId: string): PaymentRecord | null {
    const row = this.queryOne("SELECT * FROM payments WHERE id = ?", paymentId);
    return row ? mapPayment(row) : null;
  }

  getPaymentByExtendKey(extendKey: string): PaymentRecord | null {
    const row = this.queryOne("SELECT * FROM payments WHERE extend_key = ?", extendKey);
    return row ? mapPayment(row) : null;
  }

  listPendingPayments(): PaymentRecord[] {
    return this.queryAll(
      "SELECT * FROM payments WHERE state IN ('invoice_created', 'in_flight') ORDER BY created_at_ms ASC",
    ).map(mapPayment);
  }

  getNextSequenceNo(sessionId: string): number {
    const row = this.queryOne(
      "SELECT COALESCE(MAX(sequence_no), 0) AS max_seq FROM payments WHERE session_id = ?",
      sessionId,
    );
    return toNumber(row?.max_seq ?? 0, "max_seq") + 1;
  }

  insertPayment(payment: PaymentRecord): void {
    this.db
      .prepare(`
        INSERT INTO payments (
          id, session_id, sequence_no, kind, extend_key, minutes,
          amount_shannons, max_fee_shannons, fee_shannons,
          invoice_address, payment_hash, state, payer_status, booth_status,
          error_message, credited_at_ms, created_at_ms, updated_at_ms, confirmed_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        payment.id,
        payment.sessionId,
        payment.sequenceNo,
        payment.kind,
        payment.extendKey,
        payment.minutes,
        payment.amountShannons,
        payment.maxFeeShannons,
        payment.feeShannons,
        payment.invoiceAddress,
        payment.paymentHash,
        payment.state,
        payment.payerStatus,
        payment.boothStatus,
        payment.errorMessage,
        payment.creditedAtMs,
        payment.createdAtMs,
        payment.updatedAtMs,
        payment.confirmedAtMs,
      );
  }

  updatePayment(
    paymentId: string,
    patch: Partial<{
      feeShannons: bigint | null;
      state: PaymentState;
      payerStatus: FiberPaymentStatus | null;
      boothStatus: FiberInvoiceStatus | null;
      errorMessage: string | null;
      creditedAtMs: number | null;
      updatedAtMs: number;
      confirmedAtMs: number | null;
    }>,
  ): void {
    const clauses: string[] = [];
    const values: SQLInputValue[] = [];

    if (patch.feeShannons !== undefined) {
      clauses.push("fee_shannons = ?");
      values.push(patch.feeShannons);
    }
    if (patch.state !== undefined) {
      clauses.push("state = ?");
      values.push(patch.state);
    }
    if (patch.payerStatus !== undefined) {
      clauses.push("payer_status = ?");
      values.push(patch.payerStatus);
    }
    if (patch.boothStatus !== undefined) {
      clauses.push("booth_status = ?");
      values.push(patch.boothStatus);
    }
    if (patch.errorMessage !== undefined) {
      clauses.push("error_message = ?");
      values.push(patch.errorMessage);
    }
    if (patch.creditedAtMs !== undefined) {
      clauses.push("credited_at_ms = ?");
      values.push(patch.creditedAtMs);
    }
    if (patch.updatedAtMs !== undefined) {
      clauses.push("updated_at_ms = ?");
      values.push(patch.updatedAtMs);
    }
    if (patch.confirmedAtMs !== undefined) {
      clauses.push("confirmed_at_ms = ?");
      values.push(patch.confirmedAtMs);
    }

    if (clauses.length === 0) return;
    values.push(paymentId);
    this.db.prepare(`UPDATE payments SET ${clauses.join(", ")} WHERE id = ?`).run(...values);
  }

  createBoost(boost: BoostRecord): void {
    this.db
      .prepare(`
        INSERT INTO boosts (id, port_id, started_at_ms, expires_at_ms, operator_note)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(
        boost.id,
        boost.portId,
        boost.startedAtMs,
        boost.expiresAtMs,
        boost.operatorNote,
      );
  }

  getActiveBoostForPort(portId: string, nowMs: number): BoostRecord | null {
    const row = this.queryOne(
      "SELECT * FROM boosts WHERE port_id = ? AND expires_at_ms > ? ORDER BY expires_at_ms DESC LIMIT 1",
      portId,
      nowMs,
    );
    return row ? mapBoost(row) : null;
  }
}
