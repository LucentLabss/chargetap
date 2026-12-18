import type { ChargingAsset } from "./types.ts";

const BASE_UNITS_PER_CKB = 100_000_000n;
const BASE_UNITS_PER_RUSD = 100_000_000n;

export const CKB_ASSET: ChargingAsset = {
  id: "ckb",
  displayName: "CKB",
  decimals: 8,
  pricePerMinute: BASE_UNITS_PER_CKB,
  channelReserve: 100n * BASE_UNITS_PER_CKB,
  minimumChannelFunding: 100n * BASE_UNITS_PER_CKB,
  udtTypeScript: null,
};

export const RUSD_ASSET: ChargingAsset = {
  id: "rusd",
  displayName: "RUSD",
  decimals: 8,
  pricePerMinute: BASE_UNITS_PER_RUSD / 100n,
  channelReserve: 0n,
  minimumChannelFunding: 10n * BASE_UNITS_PER_RUSD,
  udtTypeScript: {
    code_hash: "0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a",
    hash_type: "type",
    args: "0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b",
  },
};

export const ACCEPTED_CHARGING_ASSETS: readonly ChargingAsset[] = [CKB_ASSET, RUSD_ASSET];

export function findChargingAssetById(assetId: string): ChargingAsset | null {
  return ACCEPTED_CHARGING_ASSETS.find((asset) => asset.id === assetId) ?? null;
}
