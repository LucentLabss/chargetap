import type { ChargingAsset, ChargingMode, ChargingQuote } from "./types.ts";

const EXTENSION_ALLOWANCE_MINUTES: Record<ChargingMode, number> = {
  "fixed-time": 0,
  "tap-to-extend": 10,
  continuous: 30,
};

export function quoteChargingSession(request: {
  asset: ChargingAsset;
  mode: ChargingMode;
  requestedMinutes: number;
}): ChargingQuote {
  const { asset, mode, requestedMinutes } = request;
  if (!Number.isInteger(requestedMinutes) || requestedMinutes < 1) {
    throw new RangeError("Requested charging time must be a whole number of minutes");
  }
  const initialCharge = asset.pricePerMinute * BigInt(requestedMinutes);
  const depositedMinutes = requestedMinutes + EXTENSION_ALLOWANCE_MINUTES[mode];
  const depositAmount = asset.pricePerMinute * BigInt(depositedMinutes);
  const fundingWithReserve = depositAmount + asset.channelReserve;
  const channelFundingAmount =
    fundingWithReserve > asset.minimumChannelFunding ? fundingWithReserve : asset.minimumChannelFunding;
  return { asset, mode, requestedMinutes, initialCharge, channelFundingAmount };
}
