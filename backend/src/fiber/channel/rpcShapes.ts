import { decodeAmountFromRpc } from "./amounts.ts";
import type { ChargingAsset, InvoiceStatus, PaymentChannel, PaymentChannelState, ScriptDescriptor } from "./types.ts";

export type RawNodeInfo = {
  pubkey: string;
  default_funding_lock_script: ScriptDescriptor;
};

export type RawChannelState = string | { state_name?: string };

export type RawChannel = {
  channel_id: string;
  pubkey: string;
  state: RawChannelState;
  local_balance?: string | number;
  remote_balance: string | number;
  created_at?: string | number;
  funding_udt_type_script?: ScriptDescriptor | null;
};

export type RawInvoiceResult = {
  invoice_address: string;
  invoice: { data: { payment_hash: string } };
  status?: string;
};

export type RawPayment = {
  payment_hash: string;
  status: string;
  failed_error?: string | null;
};

export type RawPeer = { pubkey: string };

const OPENING_STATE_NAMES = new Set([
  "negotiatingfunding",
  "collaboratingfundingtx",
  "signingcommitment",
  "awaitingtxsignatures",
  "awaitingchannelready",
]);

const CLOSED_STATE_NAMES = new Set(["closed", "stale"]);

function normalizeStateName(rawState: RawChannelState): string {
  const stateName = typeof rawState === "string" ? rawState : rawState.state_name;
  if (!stateName) throw new Error("Fiber channel has no state name");
  return stateName.toLowerCase().replace(/[^a-z]/g, "");
}

export function interpretChannelState(rawState: RawChannelState): PaymentChannelState | "closed" {
  const stateName = normalizeStateName(rawState);
  if (OPENING_STATE_NAMES.has(stateName)) return "opening";
  if (stateName === "channelready") return "ready";
  if (stateName === "shuttingdown") return "closing";
  if (CLOSED_STATE_NAMES.has(stateName)) return "closed";
  throw new Error(`Unrecognised Fiber channel state: ${stateName}`);
}

function scriptsAreEqual(left: ScriptDescriptor, right: ScriptDescriptor): boolean {
  return (
    left.code_hash.toLowerCase() === right.code_hash.toLowerCase() &&
    left.hash_type === right.hash_type &&
    left.args.toLowerCase() === right.args.toLowerCase()
  );
}

export function channelFundsAsset(rawChannel: RawChannel, asset: ChargingAsset): boolean {
  const fundingScript = rawChannel.funding_udt_type_script ?? null;
  if (asset.udtTypeScript === null) return fundingScript === null;
  return fundingScript !== null && scriptsAreEqual(fundingScript, asset.udtTypeScript);
}

export function pickMostRecentOpenChannel(rawChannels: RawChannel[]): RawChannel | null {
  const openChannels = rawChannels.filter((rawChannel) => interpretChannelState(rawChannel.state) !== "closed");
  const createdAt = (rawChannel: RawChannel) => decodeAmountFromRpc(rawChannel.created_at ?? 0);
  openChannels.sort((earlier, later) => (createdAt(later) > createdAt(earlier) ? 1 : -1));
  return openChannels[0] ?? null;
}

export function toPaymentChannel(rawChannel: RawChannel, asset: ChargingAsset): PaymentChannel {
  const state = interpretChannelState(rawChannel.state);
  if (state === "closed") throw new Error("A closed Fiber channel cannot be used for charging");
  return {
    channelId: rawChannel.channel_id,
    counterpartyPublicKey: rawChannel.pubkey,
    assetId: asset.id,
    state,
    spendableBalance: decodeAmountFromRpc(rawChannel.remote_balance),
  };
}

export function interpretInvoiceStatus(rawStatus: string): InvoiceStatus {
  const status = rawStatus.toLowerCase();
  if (status === "open" || status === "received" || status === "paid" || status === "cancelled" || status === "expired") {
    return status;
  }
  throw new Error(`Unrecognised Fiber invoice status: ${rawStatus}`);
}
