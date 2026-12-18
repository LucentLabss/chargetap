/**
 * Loads optional .env settings and parses validated server, SQLite, booth, and Fiber RPC configuration.
 */
import fs from "node:fs";
import path from "node:path";
import type { ChargingServiceTiming } from "./fiber/charging/chargingService.ts";
import type { FiberMode, PortSeedConfig } from "./types.ts";

export interface ChargingMerchantConfig {
  rpcUrl: string;
  rpcToken: string | undefined;
  peerAddress: string;
  timing: Partial<ChargingServiceTiming>;
}

export interface ChargingBoothConfig {
  id: string;
  label: string;
  rpcUrl: string;
  rpcToken?: string;
  routed: boolean;
}

export interface AppConfig {
  host: string;
  port: number;
  corsOrigin: string;
  dbPath: string;
  fiberMode: FiberMode;
  fiberCurrency: string;
  payerRpcUrl: string;
  payerRpcToken: string;
  ports: PortSeedConfig[];
  maxFeeShannons: bigint;
  minuteDurationMs: number;
  renewalLeadMs: number;
  workerIntervalMs: number;
  invoiceExpirySeconds: number;
  portSimulated: boolean;
  boostDurationMs: number;
  mockSettleDelayMs: number;
  mockFeeShannons: bigint;
  chargingMerchant?: ChargingMerchantConfig | null;
  chargingBooths?: ChargingBoothConfig[];
  enableLegacyPortsWorker?: boolean;
  fiberWsProxyTarget?: string;
}

function loadDotEnv(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parseBigIntEnv(name: string, fallback: bigint): bigint {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`Invalid integer value for ${name}: ${raw}`);
  }
  return BigInt(raw.trim());
}

function parseIntEnv(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < min) {
    throw new Error(`Invalid integer value for ${name}: ${raw}`);
  }
  return parsed;
}

function parseBoolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(`Invalid boolean value for ${name}: ${raw}`);
}

interface RawPortJson {
  id: string;
  boothId?: string;
  boothLabel?: string;
  portLabel?: string;
  pricePerMinuteShannons: string | number;
  maxFeeShannons?: string | number;
  rpcUrl?: string;
  rpcToken?: string;
  simulated?: boolean;
  enabled?: boolean;
}

function parsePorts(
  maxFeeShannons: bigint,
  portSimulated: boolean,
): PortSeedConfig[] {
  const rawPortsJson = process.env.PORTS_JSON;
  if (rawPortsJson && rawPortsJson.trim() !== "") {
    const parsed = JSON.parse(rawPortsJson) as RawPortJson[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error("PORTS_JSON must be a non-empty JSON array");
    }
    return parsed.map((entry, index) => {
      if (!entry.id) {
        throw new Error(`PORTS_JSON[${index}] is missing required field 'id'`);
      }
      return {
        id: entry.id,
        boothId: entry.boothId ?? entry.id,
        boothLabel: entry.boothLabel ?? entry.id,
        portLabel: entry.portLabel ?? "Port 1",
        pricePerMinuteShannons: BigInt(String(entry.pricePerMinuteShannons)),
        maxFeeShannons:
          entry.maxFeeShannons !== undefined
            ? BigInt(String(entry.maxFeeShannons))
            : maxFeeShannons,
        rpcUrl: entry.rpcUrl ?? "",
        rpcToken: entry.rpcToken,
        simulated: entry.simulated ?? portSimulated,
        enabled: entry.enabled ?? true,
      };
    });
  }

  const boothAId = process.env.BOOTH_A_ID?.trim() || "booth-a";
  const boothBId = process.env.BOOTH_B_ID?.trim() || "booth-b";

  return [
    {
      id: boothAId,
      boothId: boothAId,
      boothLabel: process.env.BOOTH_A_LABEL?.trim() || "Booth A · Main Campus",
      portLabel: "Port 1",
      pricePerMinuteShannons: parseBigIntEnv("BOOTH_A_RATE_SHANNONS", 100_000_000n),
      maxFeeShannons,
      rpcUrl: process.env.BOOTH_A_RPC_URL?.trim() || "http://127.0.0.1:8228",
      rpcToken: process.env.BOOTH_A_RPC_TOKEN?.trim() || undefined,
      simulated: portSimulated,
      enabled: true,
    },
    {
      id: boothBId,
      boothId: boothBId,
      boothLabel: process.env.BOOTH_B_LABEL?.trim() || "Booth B · Bus Terminal",
      portLabel: "Port 1",
      pricePerMinuteShannons: parseBigIntEnv("BOOTH_B_RATE_SHANNONS", 150_000_000n),
      maxFeeShannons,
      rpcUrl: process.env.BOOTH_B_RPC_URL?.trim() || "http://127.0.0.1:8229",
      rpcToken: process.env.BOOTH_B_RPC_TOKEN?.trim() || undefined,
      simulated: portSimulated,
      enabled: true,
    },
  ];
}

function parseChargingMerchant(): ChargingMerchantConfig | null {
  const peerAddress = process.env.FIBER_MERCHANT_P2P_ADDRESS?.trim();
  if (!peerAddress) return null;
  const timing: Partial<ChargingServiceTiming> = {};
  if (process.env.CHARGING_IDLE_CHANNEL_CLOSE_DELAY_MS) {
    timing.idleChannelCloseDelayMs = parseIntEnv("CHARGING_IDLE_CHANNEL_CLOSE_DELAY_MS", 0, 0);
  }
  if (process.env.CHARGING_CHANNEL_OPEN_TIMEOUT_MS) {
    timing.channelOpenTimeoutMs = parseIntEnv("CHARGING_CHANNEL_OPEN_TIMEOUT_MS", 0, 1);
  }
  if (process.env.CHARGING_INVOICE_EXPIRY_SECONDS) {
    timing.invoiceExpirySeconds = parseIntEnv("CHARGING_INVOICE_EXPIRY_SECONDS", 0, 10);
  }
  if (process.env.CHARGING_ROUTING_FEE_BUFFER_SHANNONS) {
    timing.routingFeeBufferShannons = parseBigIntEnv("CHARGING_ROUTING_FEE_BUFFER_SHANNONS", 0n);
  }
  return {
    rpcUrl: process.env.FIBER_MERCHANT_RPC_URL?.trim() || "http://127.0.0.1:8227",
    rpcToken: process.env.FIBER_MERCHANT_RPC_TOKEN?.trim() || undefined,
    peerAddress,
    timing,
  };
}

interface RawChargingBoothJson {
  id: string;
  label?: string;
  rpcUrl: string;
  rpcToken?: string;
  routed?: boolean;
}

function parseChargingBooths(
  merchant: ChargingMerchantConfig | null,
): ChargingBoothConfig[] | undefined {
  if (!merchant) return undefined;

  const rawJson = process.env.CHARGING_BOOTHS_JSON?.trim();
  if (rawJson) {
    const parsed = JSON.parse(rawJson) as RawChargingBoothJson[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error("CHARGING_BOOTHS_JSON must be a non-empty JSON array");
    }
    return parsed.map((entry, idx) => {
      if (!entry.id || !entry.rpcUrl) {
        throw new Error(`CHARGING_BOOTHS_JSON[${idx}] requires 'id' and 'rpcUrl'`);
      }
      return {
        id: entry.id,
        label: entry.label ?? entry.id,
        rpcUrl: entry.rpcUrl,
        ...(entry.rpcToken ? { rpcToken: entry.rpcToken } : {}),
        routed: entry.routed ?? entry.rpcUrl !== merchant.rpcUrl,
      };
    });
  }

  const boothARpc = process.env.FIBER_BOOTH_A_RPC_URL?.trim();
  const boothBRpc = process.env.FIBER_BOOTH_B_RPC_URL?.trim();
  if (!boothARpc && !boothBRpc) {
    return undefined;
  }

  const booths: ChargingBoothConfig[] = [];
  const effectiveBoothARpc = boothARpc || merchant.rpcUrl;
  booths.push({
    id: "booth-a",
    label: process.env.FIBER_BOOTH_A_LABEL?.trim() || "Booth A · Main Campus",
    rpcUrl: effectiveBoothARpc,
    ...(process.env.FIBER_BOOTH_A_RPC_TOKEN?.trim()
      ? { rpcToken: process.env.FIBER_BOOTH_A_RPC_TOKEN.trim() }
      : effectiveBoothARpc === merchant.rpcUrl && merchant.rpcToken
        ? { rpcToken: merchant.rpcToken }
        : {}),
    routed: effectiveBoothARpc !== merchant.rpcUrl,
  });

  if (boothBRpc) {
    booths.push({
      id: "booth-b",
      label: process.env.FIBER_BOOTH_B_LABEL?.trim() || "Booth B · Bus Terminal",
      rpcUrl: boothBRpc,
      ...(process.env.FIBER_BOOTH_B_RPC_TOKEN?.trim()
        ? { rpcToken: process.env.FIBER_BOOTH_B_RPC_TOKEN.trim() }
        : {}),
      routed: boothBRpc !== merchant.rpcUrl,
    });
  }

  return booths;
}

export function loadConfig(cwd = process.cwd()): AppConfig {
  loadDotEnv(path.join(cwd, ".env"));

  const rawFiberMode = (process.env.FIBER_MODE?.trim() || "mock").toLowerCase();
  if (rawFiberMode !== "mock" && rawFiberMode !== "live") {
    throw new Error(`FIBER_MODE must be 'mock' or 'live', got: ${rawFiberMode}`);
  }
  const fiberMode: FiberMode = rawFiberMode;

  const maxFeeShannons = parseBigIntEnv("MAX_FEE_SHANNONS", 1_000_000n);
  const portSimulated = parseBoolEnv("PORT_SIMULATED", true);
  const ports = parsePorts(maxFeeShannons, portSimulated);
  const payerRpcUrl = process.env.PAYER_RPC_URL?.trim() || "http://127.0.0.1:8227";
  const chargingMerchant = parseChargingMerchant();
  const chargingBooths = parseChargingBooths(chargingMerchant);
  const enableLegacyPortsWorker = parseBoolEnv(
    "ENABLE_LEGACY_PORTS_WORKER",
    chargingMerchant === null,
  );
  const fiberWsProxyTarget = process.env.FIBER_WS_PROXY_TARGET?.trim() || undefined;

  if (fiberMode === "live") {
    if (!payerRpcUrl) {
      throw new Error("PAYER_RPC_URL is required when FIBER_MODE=live");
    }
    for (const p of ports) {
      if (!p.rpcUrl) {
        throw new Error(`rpcUrl is required for port ${p.id} when FIBER_MODE=live`);
      }
    }
  }

  return {
    host: process.env.HOST?.trim() || "0.0.0.0",
    port: parseIntEnv("PORT", 4000, 0),
    corsOrigin: process.env.CORS_ORIGIN?.trim() || "*",
    dbPath: process.env.DB_PATH?.trim() || "./data/chargetap.db",
    fiberMode,
    fiberCurrency: process.env.FIBER_CURRENCY?.trim() || "Fibt",
    payerRpcUrl,
    payerRpcToken: process.env.PAYER_RPC_TOKEN?.trim() || "",
    ports,
    maxFeeShannons,
    minuteDurationMs: parseIntEnv("MINUTE_DURATION_MS", 60_000, 100),
    renewalLeadMs: parseIntEnv("RENEWAL_LEAD_MS", 15_000, 0),
    workerIntervalMs: parseIntEnv("WORKER_INTERVAL_MS", 1_000, 50),
    invoiceExpirySeconds: parseIntEnv("INVOICE_EXPIRY_SECONDS", 120, 10),
    portSimulated,
    boostDurationMs: parseIntEnv("BOOST_DURATION_MS", 120_000, 1_000),
    mockSettleDelayMs: parseIntEnv("MOCK_SETTLE_DELAY_MS", 1_500, 0),
    mockFeeShannons: parseBigIntEnv("MOCK_FEE_SHANNONS", 10_000n),
    chargingMerchant,
    ...(chargingBooths ? { chargingBooths } : {}),
    enableLegacyPortsWorker,
    ...(fiberWsProxyTarget ? { fiberWsProxyTarget } : {}),
  };
}
