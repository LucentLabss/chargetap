/**
 * In-memory mock Fiber Network adapter with multi-booth routing simulation and fault-injection hooks for tests and previews.
 */
import crypto from "node:crypto";
import type { FiberInvoiceStatus, FiberPaymentStatus } from "../types.ts";
import {
  FiberRpcError,
  UncertainSendError,
  type FiberClient,
  type FiberNodeHealth,
  type InvoiceStatusResult,
  type NewInvoiceParams,
  type NewInvoiceResult,
  type PaymentStatusResult,
  type SendPaymentParams,
} from "./types.ts";

export interface MockFiberAdapterOptions {
  initialPayerBalanceShannons?: bigint;
  settleDelayMs?: number;
  feeShannons?: bigint;
  boothIds?: string[];
  now?: () => number;
}

interface MockInvoiceRecord {
  boothId: string;
  amountShannons: bigint;
  invoiceAddress: string;
  paymentHash: string;
  expiresAtMs: number;
  status: FiberInvoiceStatus;
  paidReadyAtMs: number | null;
}

interface MockPaymentRecord {
  paymentHash: string;
  boothId: string;
  amountShannons: bigint;
  feeShannons: bigint;
  settleAtMs: number;
  stalled: boolean;
  failReason: string | null;
  status: FiberPaymentStatus;
  debited: boolean;
  creditedToBooth: boolean;
}

export class MockFiberAdapter implements FiberClient {
  readonly mode = "mock" as const;

  private payerBalanceShannons: bigint;
  private readonly settleDelayMs: number;
  private readonly defaultFeeShannons: bigint;
  private readonly boothIds: string[];
  private readonly now: () => number;

  private readonly invoices = new Map<string, MockInvoiceRecord>();
  private readonly invoicesByAddress = new Map<string, MockInvoiceRecord>();
  private readonly payments = new Map<string, MockPaymentRecord>();
  private readonly boothReceived = new Map<string, bigint>();

  private nextSendError: string | null = null;
  private nextFailAfterSendReason: string | null = null;
  private nextStalled = false;
  private nextUncertainSend = false;
  private nextBoothPaidDelayMs = 0;

  constructor(options: MockFiberAdapterOptions = {}) {
    this.payerBalanceShannons = options.initialPayerBalanceShannons ?? 100_000_000_000n;
    this.settleDelayMs = options.settleDelayMs ?? 1_500;
    this.defaultFeeShannons = options.feeShannons ?? 10_000n;
    this.boothIds = options.boothIds ?? ["booth-a", "booth-b"];
    this.now = options.now ?? (() => Date.now());
  }

  setPayerBalance(amountShannons: bigint): void {
    this.payerBalanceShannons = amountShannons;
  }

  getPayerBalance(): bigint {
    return this.payerBalanceShannons;
  }

  getBoothReceived(boothId: string): bigint {
    return this.boothReceived.get(boothId) ?? 0n;
  }

  failNextSend(reason: string): void {
    this.nextSendError = reason;
  }

  failNextPaymentAfterSend(reason: string): void {
    this.nextFailAfterSendReason = reason;
  }

  stallNextPayment(): void {
    this.nextStalled = true;
  }

  uncertainSendOnce(): void {
    this.nextUncertainSend = true;
  }

  delayNextBoothPaid(extraMs: number): void {
    this.nextBoothPaidDelayMs = extraMs;
  }

  private advanceState(paymentHash: string): void {
    const payment = this.payments.get(paymentHash);
    const invoice = this.invoices.get(paymentHash);
    const nowMs = this.now();

    if (invoice && invoice.status === "Open" && nowMs >= invoice.expiresAtMs && !payment) {
      invoice.status = "Expired";
      return;
    }

    if (!payment || !invoice) return;
    if (payment.status === "Success" || payment.status === "Failed") {
      if (
        payment.status === "Success" &&
        invoice.status === "Received" &&
        invoice.paidReadyAtMs !== null &&
        nowMs >= invoice.paidReadyAtMs
      ) {
        invoice.status = "Paid";
        if (!payment.creditedToBooth) {
          payment.creditedToBooth = true;
          this.boothReceived.set(
            payment.boothId,
            this.getBoothReceived(payment.boothId) + payment.amountShannons,
          );
        }
      }
      return;
    }

    if (payment.stalled) {
      return;
    }

    if (nowMs < payment.settleAtMs) {
      return;
    }

    if (payment.failReason) {
      payment.status = "Failed";
      invoice.status = "Cancelled";
      return;
    }

    const totalCost = payment.amountShannons + payment.feeShannons;
    if (this.payerBalanceShannons < totalCost) {
      payment.failReason = "Insufficient payer channel liquidity";
      payment.status = "Failed";
      invoice.status = "Cancelled";
      return;
    }

    if (!payment.debited) {
      this.payerBalanceShannons -= totalCost;
      payment.debited = true;
    }
    payment.status = "Success";

    if (invoice.paidReadyAtMs !== null && nowMs < invoice.paidReadyAtMs) {
      invoice.status = "Received";
      return;
    }

    invoice.status = "Paid";
    if (!payment.creditedToBooth) {
      payment.creditedToBooth = true;
      this.boothReceived.set(
        payment.boothId,
        this.getBoothReceived(payment.boothId) + payment.amountShannons,
      );
    }
  }

  async newInvoice(params: NewInvoiceParams): Promise<NewInvoiceResult> {
    const paymentHash = `0x${crypto.randomBytes(32).toString("hex")}`;
    const invoiceAddress = `fibt1mock_${params.boothId}_${paymentHash.slice(2, 18)}`;
    const record: MockInvoiceRecord = {
      boothId: params.boothId,
      amountShannons: params.amountShannons,
      invoiceAddress,
      paymentHash,
      expiresAtMs: this.now() + params.expirySeconds * 1000,
      status: "Open",
      paidReadyAtMs: null,
    };
    this.invoices.set(paymentHash, record);
    this.invoicesByAddress.set(invoiceAddress, record);
    return { invoiceAddress, paymentHash };
  }

  async sendPayment(params: SendPaymentParams): Promise<PaymentStatusResult> {
    if (this.nextSendError !== null) {
      const reason = this.nextSendError;
      this.nextSendError = null;
      throw new FiberRpcError(reason);
    }

    const invoice =
      this.invoices.get(params.paymentHash) ??
      this.invoicesByAddress.get(params.invoiceAddress);
    if (!invoice) {
      throw new FiberRpcError(`Unknown mock invoice for hash ${params.paymentHash}`);
    }

    const feeShannons = this.defaultFeeShannons;
    if (feeShannons > params.maxFeeShannons) {
      throw new FiberRpcError("Routing fee exceeds max_fee_amount");
    }

    const existing = this.payments.get(invoice.paymentHash);
    if (existing) {
      this.advanceState(invoice.paymentHash);
      return {
        paymentHash: existing.paymentHash,
        status: existing.status,
        feeShannons: existing.feeShannons,
        failedError: existing.failReason,
      };
    }

    const nowMs = this.now();
    const failReason = this.nextFailAfterSendReason;
    this.nextFailAfterSendReason = null;

    const stalled = this.nextStalled;
    this.nextStalled = false;

    const uncertain = this.nextUncertainSend;
    this.nextUncertainSend = false;

    const extraBoothDelay = this.nextBoothPaidDelayMs;
    this.nextBoothPaidDelayMs = 0;

    const settleAtMs = nowMs + this.settleDelayMs;
    invoice.paidReadyAtMs = extraBoothDelay > 0 ? settleAtMs + extraBoothDelay : settleAtMs;

    const payment: MockPaymentRecord = {
      paymentHash: invoice.paymentHash,
      boothId: invoice.boothId,
      amountShannons: invoice.amountShannons,
      feeShannons,
      settleAtMs,
      stalled,
      failReason,
      status: "Inflight",
      debited: false,
      creditedToBooth: false,
    };
    this.payments.set(invoice.paymentHash, payment);

    if (uncertain) {
      throw new UncertainSendError("Simulated transport timeout after payer accepted send_payment");
    }

    this.advanceState(invoice.paymentHash);

    return {
      paymentHash: payment.paymentHash,
      status: payment.status,
      feeShannons: payment.feeShannons,
      failedError: payment.failReason,
    };
  }

  async getPayment(params: { paymentHash: string }): Promise<PaymentStatusResult> {
    this.advanceState(params.paymentHash);
    const payment = this.payments.get(params.paymentHash);
    if (!payment) {
      throw new FiberRpcError(`Mock payment not found: ${params.paymentHash}`);
    }
    return {
      paymentHash: payment.paymentHash,
      status: payment.status,
      feeShannons: payment.feeShannons,
      failedError: payment.failReason,
    };
  }

  async getInvoice(params: {
    boothId: string;
    paymentHash: string;
  }): Promise<InvoiceStatusResult> {
    this.advanceState(params.paymentHash);
    const invoice = this.invoices.get(params.paymentHash);
    if (!invoice || invoice.boothId !== params.boothId) {
      throw new FiberRpcError(
        `Mock invoice not found for booth ${params.boothId}: ${params.paymentHash}`,
      );
    }
    return {
      paymentHash: invoice.paymentHash,
      status: invoice.status,
    };
  }

  async healthCheck(): Promise<FiberNodeHealth[]> {
    return [
      { node: "payer", reachable: true },
      ...this.boothIds.map((boothId) => ({ node: boothId, reachable: true })),
    ];
  }
}
