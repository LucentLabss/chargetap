/**
 * Shared Fiber client interface, RPC payload types, and payment/transport error classes.
 */
import type { FiberInvoiceStatus, FiberMode, FiberPaymentStatus } from "../types.ts";

export interface NewInvoiceParams {
  boothId: string;
  amountShannons: bigint;
  description: string;
  expirySeconds: number;
}

export interface NewInvoiceResult {
  invoiceAddress: string;
  paymentHash: string;
}

export interface SendPaymentParams {
  invoiceAddress: string;
  paymentHash: string;
  maxFeeShannons: bigint;
}

export interface PaymentStatusResult {
  paymentHash: string;
  status: FiberPaymentStatus;
  feeShannons: bigint | null;
  failedError: string | null;
}

export interface InvoiceStatusResult {
  paymentHash: string;
  status: FiberInvoiceStatus;
}

export interface FiberNodeHealth {
  node: string;
  reachable: boolean;
  error?: string;
}

export interface FiberClient {
  readonly mode: FiberMode;
  newInvoice(params: NewInvoiceParams): Promise<NewInvoiceResult>;
  sendPayment(params: SendPaymentParams): Promise<PaymentStatusResult>;
  getPayment(params: { paymentHash: string }): Promise<PaymentStatusResult>;
  getInvoice(params: { boothId: string; paymentHash: string }): Promise<InvoiceStatusResult>;
  healthCheck?(): Promise<FiberNodeHealth[]>;
}

export class UncertainSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UncertainSendError";
  }
}

export class FiberRpcError extends Error {
  readonly rpcCode?: number;

  constructor(message: string, rpcCode?: number) {
    super(message);
    this.name = "FiberRpcError";
    this.rpcCode = rpcCode;
  }
}
