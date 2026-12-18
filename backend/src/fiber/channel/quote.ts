import type { ChargingAsset, ChargingMode, ChargingQuote } from "./types.ts";

const EXTENSION_ALLOWANCE_MINUTES: Record<ChargingMode, number> = {
  "fixed-time": 0,
  "tap-to-extend": 10,
  continuous: 30,
};

export const MAX_REQUESTED_MINUTES = 60;

export function quoteChargingSession(request: {
  asset: ChargingAsset;
  mode: ChargingMode;
  requestedMinutes: number;
  batteryMinutes?: number;
}): ChargingQuote {
  const { asset, mode, requestedMinutes, batteryMinutes } = request;
  if (!Number.isSafeInteger(requestedMinutes) || requestedMinutes < 1) {
    throw new RangeError("Requested charging time must be a whole number of minutes");
  }
  if (requestedMinutes > MAX_REQUESTED_MINUTES) {
    throw new RangeError(`Requested charging time cannot exceed ${MAX_REQUESTED_MINUTES} minutes`);
  }
  if (batteryMinutes !== undefined && (!Number.isSafeInteger(batteryMinutes) || batteryMinutes < 1)) {
    throw new RangeError("Battery charging time must be a positive number of whole minutes");
  }
  const initialCharge = asset.pricePerMinute * BigInt(mode === "tap-to-extend" ? requestedMinutes : 1);
  const plannedDeposit = BigInt(requestedMinutes) + BigInt(EXTENSION_ALLOWANCE_MINUTES[mode]);
  const batteryLimit = batteryMinutes === undefined ? plannedDeposit : BigInt(batteryMinutes);
  const depositedMinutes = mode === "tap-to-extend" || plannedDeposit < batteryLimit ? plannedDeposit : batteryLimit;
  const depositAmount = asset.pricePerMinute * depositedMinutes;
  const fundingWithReserve = depositAmount + asset.channelReserve;
  const channelFundingAmount =
    fundingWithReserve > asset.minimumChannelFunding ? fundingWithReserve : asset.minimumChannelFunding;
  return { asset, mode, requestedMinutes, initialCharge, channelFundingAmount };
}
