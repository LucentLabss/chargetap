import { expect, test } from "vitest";
import { formatAssetAmount } from "../src/core/fiber/amounts";
import { CKB_ASSET, RUSD_ASSET } from "../src/core/fiber/assets";
import { quoteChargingSession } from "../src/core/fiber/quote";

const SHANNONS_PER_CKB = 100_000_000n;

test("quote charges the requested minutes and funds the channel with deposit plus reserve", () => {
  const quote = quoteChargingSession({ asset: CKB_ASSET, mode: "tap-to-extend", requestedMinutes: 3 });
  expect(quote.initialCharge).toBe(3n * SHANNONS_PER_CKB);
  expect(quote.channelFundingAmount).toBe((3n + 10n + 100n) * SHANNONS_PER_CKB);
});

test("fixed-time deposits exactly the quote and continuous deposits a renewal allowance", () => {
  const fixed = quoteChargingSession({ asset: CKB_ASSET, mode: "fixed-time", requestedMinutes: 5 });
  const continuous = quoteChargingSession({ asset: CKB_ASSET, mode: "continuous", requestedMinutes: 5 });
  expect(fixed.channelFundingAmount).toBe(105n * SHANNONS_PER_CKB);
  expect(continuous.channelFundingAmount).toBe(135n * SHANNONS_PER_CKB);
});

test("funding never drops below the amount the merchant node auto-accepts", () => {
  const quote = quoteChargingSession({ asset: RUSD_ASSET, mode: "fixed-time", requestedMinutes: 1 });
  expect(quote.channelFundingAmount).toBe(RUSD_ASSET.minimumChannelFunding);
});

test("rejects durations that are not whole positive minutes", () => {
  for (const requestedMinutes of [0, -1, 1.5, Number.NaN]) {
    expect(() => quoteChargingSession({ asset: CKB_ASSET, mode: "fixed-time", requestedMinutes })).toThrow(RangeError);
  }
});

test("formats base units with the asset name", () => {
  expect(formatAssetAmount(123_456_789_000n, CKB_ASSET)).toBe("1,234.56 CKB");
});
