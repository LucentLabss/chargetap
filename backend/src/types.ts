/**
 * Domain types, internal database record shapes, JSON DTOs, and structured HTTP errors for ChargeTap.
 */
export type ChargingMode = "fixed-time" | "continuous" | "tap-to-extend";
export type SessionStatus = "paying" | "charging" | "stopping" | "ended" | "failed";
export type PaymentKind = "initial" | "renewal" | "extension";
export type PaymentState =
  | "invoice_created"
  | "in_flight"
  | "confirmed"
  | "failed"
  | "settled_after_stop";

export type FiberPaymentStatus = "Created" | "Inflight" | "Success" | "Failed";
export type FiberInvoiceStatus = "Open" | "Received" | "Paid" | "Cancelled" | "Expired";
export type FiberMode = "mock" | "live";

export interface PortSeedConfig {
  id: string;
  boothId: string;
  boothLabel: string;
  portLabel: string;
  pricePerMinuteShannons: bigint;
  maxFeeShannons: bigint;
  rpcUrl: string;
  rpcToken?: string;
  simulated: boolean;
  enabled: boolean;
}

export interface PortRecord {
  id: string;
  boothId: string;
  boothLabel: string;
  portLabel: string;
  pricePerMinuteShannons: bigint;
  maxFeeShannons: bigint;
  rpcUrl: string;
  simulated: boolean;
  enabled: boolean;
}

export interface SessionRecord {
  id: string;
  portId: string;
  startKey: string;
  mode: ChargingMode;
  initialMinutes: number;
  status: SessionStatus;
  pricePerMinuteShannons: bigint;
  maxFeeShannons: bigint;
  spendingLimitShannons: bigint;
  totalSpentShannons: bigint;
  paidUntilMs: number | null;
  paymentError: string | null;
  endReason: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  stoppedAtMs: number | null;
  endedAtMs: number | null;
}

export interface PaymentRecord {
  id: string;
  sessionId: string;
  sequenceNo: number;
  kind: PaymentKind;
  extendKey: string | null;
  minutes: number;
  amountShannons: bigint;
  maxFeeShannons: bigint;
  feeShannons: bigint | null;
  invoiceAddress: string;
  paymentHash: string;
  state: PaymentState;
  payerStatus: FiberPaymentStatus | null;
  boothStatus: FiberInvoiceStatus | null;
  errorMessage: string | null;
  creditedAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  confirmedAtMs: number | null;
}

export interface BoostRecord {
  id: string;
  portId: string;
  startedAtMs: number;
  expiresAtMs: number;
  operatorNote: string | null;
}

export interface BoostDto {
  id: string;
  portId: string;
  active: boolean;
  startedAt: string;
  expiresAt: string;
  operatorNote: string | null;
}

export interface PortDto {
  id: string;
  boothId: string;
  boothLabel: string;
  portLabel: string;
  available: boolean;
  activeSessionId: string | null;
  pricePerMinuteShannons: string;
  maxFeeShannons: string;
  simulated: boolean;
  enabled: boolean;
  activeBoost: BoostDto | null;
}

export interface PaymentDto {
  id: string;
  sequenceNo: number;
  kind: PaymentKind;
  minutes: number;
  amountShannons: string;
  maxFeeShannons: string;
  feeShannons: string | null;
  paymentHash: string;
  state: PaymentState;
  payerStatus: FiberPaymentStatus | null;
  boothStatus: FiberInvoiceStatus | null;
  errorMessage: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

export interface SessionDto {
  id: string;
  portId: string;
  boothId: string;
  boothLabel: string;
  portLabel: string;
  startKey: string;
  mode: ChargingMode;
  initialMinutes: number;
  status: SessionStatus;
  portOn: boolean;
  stopped: boolean;
  renewalPending: boolean;
  pricePerMinuteShannons: string;
  maxFeeShannons: string;
  spendingLimitShannons: string;
  totalSpentShannons: string;
  remainingBudgetShannons: string;
  paidUntil: string | null;
  paymentError: string | null;
  endReason: string | null;
  simulated: boolean;
  fiberMode: FiberMode;
  serverTime: string;
  createdAt: string;
  updatedAt: string;
  stoppedAt: string | null;
  endedAt: string | null;
  payments: PaymentDto[];
}

export interface ErrorDto {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}
