/**
 * Live Nervos Fiber Network JSON-RPC 2.0 adapter for booth invoices, payer payments, and node health checks.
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

export interface LiveFiberNodeEndpoint {
  rpcUrl: string;
  token?: string;
}

export interface LiveFiberAdapterOptions {
  currency: string;
  payer: LiveFiberNodeEndpoint;
  booths: Record<string, LiveFiberNodeEndpoint>;
  requestTimeoutMs?: number;
}

interface JsonRpcResponse<T> {
  jsonrpc?: string;
  id?: string | number | null;
  result?: T;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

interface FiberNewInvoiceResponse {
  invoice_address?: string;
  invoice?: {
    data?: {
      payment_hash?: string;
    };
  };
}

interface FiberPaymentResponse {
  payment_hash?: string;
  status?: FiberPaymentStatus;
  fee?: string;
  failed_error?: string | null;
}

interface FiberInvoiceResponse {
  invoice?: {
    data?: {
      payment_hash?: string;
    };
  };
  status?: FiberInvoiceStatus;
}

export function toHexQuantity(value: bigint | number): string {
  const big = typeof value === "bigint" ? value : BigInt(value);
  if (big < 0n) {
    throw new Error(`Hex quantity cannot be negative: ${big}`);
  }
  return `0x${big.toString(16)}`;
}

export function fromHexQuantity(hex: string | undefined | null): bigint | null {
  if (!hex) return null;
  const trimmed = hex.trim();
  if (!trimmed) return null;
  return BigInt(trimmed.startsWith("0x") || trimmed.startsWith("0X") ? trimmed : `0x${trimmed}`);
}

export class LiveFiberAdapter implements FiberClient {
  readonly mode = "live" as const;
  private readonly currency: string;
  private readonly payer: LiveFiberNodeEndpoint;
  private readonly booths: Record<string, LiveFiberNodeEndpoint>;
  private readonly requestTimeoutMs: number;
  private nextRpcId = 1;

  constructor(options: LiveFiberAdapterOptions) {
    this.currency = options.currency;
    this.payer = options.payer;
    this.booths = options.booths;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  }

  private getBoothEndpoint(boothId: string): LiveFiberNodeEndpoint {
    const endpoint = this.booths[boothId];
    if (!endpoint || !endpoint.rpcUrl) {
      throw new FiberRpcError(`No RPC endpoint configured for booth '${boothId}'`);
    }
    return endpoint;
  }

  private async callRpc<T>(
    endpoint: LiveFiberNodeEndpoint,
    method: string,
    params: unknown[],
    options: { uncertainOnTransportFailure?: boolean } = {},
  ): Promise<T> {
    const id = this.nextRpcId++;
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (endpoint.token) {
      headers.authorization = `Bearer ${endpoint.token}`;
    }

    let response: Response;
    try {
      response = await fetch(endpoint.rpcUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params,
        }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (options.uncertainOnTransportFailure) {
        throw new UncertainSendError(`send_payment transport failure (${method}): ${message}`);
      }
      throw new FiberRpcError(`RPC transport failure (${method}): ${message}`);
    }

    if (!response.ok) {
      const message = `RPC HTTP ${response.status} from ${method}`;
      if (options.uncertainOnTransportFailure && response.status >= 500) {
        throw new UncertainSendError(message);
      }
      throw new FiberRpcError(message);
    }

    let payload: JsonRpcResponse<T>;
    try {
      payload = (await response.json()) as JsonRpcResponse<T>;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (options.uncertainOnTransportFailure) {
        throw new UncertainSendError(`Invalid JSON response from ${method}: ${message}`);
      }
      throw new FiberRpcError(`Invalid JSON response from ${method}: ${message}`);
    }

    if (payload.error) {
      throw new FiberRpcError(
        payload.error.message || `RPC error in ${method}`,
        payload.error.code,
      );
    }

    if (payload.result === undefined) {
      throw new FiberRpcError(`Missing JSON-RPC result from ${method}`);
    }

    return payload.result;
  }

  async newInvoice(params: NewInvoiceParams): Promise<NewInvoiceResult> {
    const booth = this.getBoothEndpoint(params.boothId);
    const paymentPreimage = `0x${crypto.randomBytes(32).toString("hex")}`;
    const result = await this.callRpc<FiberNewInvoiceResponse>(booth, "new_invoice", [
      {
        amount: toHexQuantity(params.amountShannons),
        currency: this.currency,
        description: params.description,
        expiry: toHexQuantity(params.expirySeconds),
        payment_preimage: paymentPreimage,
        hash_algorithm: "sha256",
      },
    ]);

    const invoiceAddress = result.invoice_address;
    const paymentHash = result.invoice?.data?.payment_hash;
    if (!invoiceAddress || !paymentHash) {
      throw new FiberRpcError("new_invoice response missing invoice_address or payment_hash");
    }

    return {
      invoiceAddress,
      paymentHash,
    };
  }

  async sendPayment(params: SendPaymentParams): Promise<PaymentStatusResult> {
    const result = await this.callRpc<FiberPaymentResponse>(
      this.payer,
      "send_payment",
      [
        {
          invoice: params.invoiceAddress,
          max_fee_amount: toHexQuantity(params.maxFeeShannons),
        },
      ],
      { uncertainOnTransportFailure: true },
    );

    return {
      paymentHash: result.payment_hash ?? params.paymentHash,
      status: result.status ?? "Inflight",
      feeShannons: fromHexQuantity(result.fee),
      failedError: result.failed_error ?? null,
    };
  }

  async getPayment(params: { paymentHash: string }): Promise<PaymentStatusResult> {
    const result = await this.callRpc<FiberPaymentResponse>(this.payer, "get_payment", [
      { payment_hash: params.paymentHash },
    ]);

    if (!result.status) {
      throw new FiberRpcError("get_payment response missing status");
    }

    return {
      paymentHash: result.payment_hash ?? params.paymentHash,
      status: result.status,
      feeShannons: fromHexQuantity(result.fee),
      failedError: result.failed_error ?? null,
    };
  }

  async getInvoice(params: {
    boothId: string;
    paymentHash: string;
  }): Promise<InvoiceStatusResult> {
    const booth = this.getBoothEndpoint(params.boothId);
    const result = await this.callRpc<FiberInvoiceResponse>(booth, "get_invoice", [
      { payment_hash: params.paymentHash },
    ]);

    if (!result.status) {
      throw new FiberRpcError("get_invoice response missing status");
    }

    return {
      paymentHash: result.invoice?.data?.payment_hash ?? params.paymentHash,
      status: result.status,
    };
  }

  async healthCheck(): Promise<FiberNodeHealth[]> {
    const checks: Array<{ node: string; endpoint: LiveFiberNodeEndpoint }> = [
      { node: "payer", endpoint: this.payer },
      ...Object.entries(this.booths).map(([boothId, endpoint]) => ({
        node: boothId,
        endpoint,
      })),
    ];

    return Promise.all(
      checks.map(async ({ node, endpoint }) => {
        try {
          await this.callRpc<unknown>(endpoint, "node_info", []);
          return { node, reachable: true };
        } catch (error) {
          return {
            node,
            reachable: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );
  }
}
