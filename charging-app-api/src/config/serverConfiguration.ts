export class ServerConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerConfigurationError";
  }
}

export type ServerConfiguration = {
  host: string;
  port: number;
  shutdownTimeoutMs: number;
  merchantRpcUrl: string;
  merchantRpcAuthToken: string | undefined;
  merchantPeerAddress: string;
  invoiceCurrency: string;
};

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;
const DEFAULT_MERCHANT_RPC_URL = "http://127.0.0.1:8227";
const DEFAULT_INVOICE_CURRENCY = "Fibt";

function readPositiveInteger(environment: NodeJS.ProcessEnv, name: string, defaultValue: number): number {
  const rawValue = environment[name];
  if (rawValue === undefined || rawValue === "") return defaultValue;
  const value = Number(rawValue);
  if (!Number.isInteger(value) || value < 1) throw new ServerConfigurationError(`${name} must be a positive integer`);
  return value;
}

function readRequired(environment: NodeJS.ProcessEnv, name: string): string {
  const value = environment[name];
  if (!value) throw new ServerConfigurationError(`${name} must be set`);
  return value;
}

export function loadServerConfiguration(environment: NodeJS.ProcessEnv = process.env): ServerConfiguration {
  return {
    host: environment.HOST || DEFAULT_HOST,
    port: readPositiveInteger(environment, "PORT", DEFAULT_PORT),
    shutdownTimeoutMs: readPositiveInteger(environment, "SHUTDOWN_TIMEOUT_MS", DEFAULT_SHUTDOWN_TIMEOUT_MS),
    merchantRpcUrl: environment.FIBER_MERCHANT_RPC_URL || DEFAULT_MERCHANT_RPC_URL,
    merchantRpcAuthToken: environment.FIBER_MERCHANT_RPC_AUTH_TOKEN || undefined,
    merchantPeerAddress: readRequired(environment, "FIBER_MERCHANT_P2P_ADDRESS"),
    invoiceCurrency: environment.FIBER_INVOICE_CURRENCY || DEFAULT_INVOICE_CURRENCY,
  };
}
