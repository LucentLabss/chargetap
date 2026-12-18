import type { ChargingAsset } from "./types.ts";

export function encodeAmountAsHex(amount: bigint): string {
  return `0x${amount.toString(16)}`;
}

export function decodeAmountFromRpc(value: string | number): bigint {
  return BigInt(value);
}

export function formatAssetQuantity(amount: bigint, asset: Pick<ChargingAsset, "decimals">): string {
  const baseUnitsPerWholeUnit = 10n ** BigInt(asset.decimals);
  const wholeUnits = amount / baseUnitsPerWholeUnit;
  const fraction = (amount % baseUnitsPerWholeUnit).toString().padStart(asset.decimals, "0").slice(0, 2);
  return `${wholeUnits.toLocaleString("en-US")}.${fraction}`;
}

export function formatAssetAmount(amount: bigint, asset: Pick<ChargingAsset, "decimals" | "displayName">): string {
  return `${formatAssetQuantity(amount, asset)} ${asset.displayName}`;
}
