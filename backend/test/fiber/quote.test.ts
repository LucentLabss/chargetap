import assert from "node:assert/strict";
import test from "node:test";
import { formatAssetAmount } from "../../src/fiber/channel/amounts.ts";
import { CKB_ASSET, RUSD_ASSET } from "../../src/fiber/channel/assets.ts";
import { MAX_REQUESTED_MINUTES, quoteChargingSession } from "../../src/fiber/channel/quote.ts";

const SHANNONS_PER_CKB = 100_000_000n;

test("quote charges the requested minutes and funds the channel with deposit plus reserve", () => {
  const quote = quoteChargingSession({ asset: CKB_ASSET, mode: "tap-to-extend", requestedMinutes: 3 });
  assert.equal(quote.initialCharge, 3n * SHANNONS_PER_CKB);
  assert.equal(quote.channelFundingAmount, (3n + 10n + 100n) * SHANNONS_PER_CKB);
});

test("fixed-time and continuous bill the first minute and fund further minutes separately", () => {
  const fixed = quoteChargingSession({ asset: CKB_ASSET, mode: "fixed-time", requestedMinutes: 5 });
  const continuous = quoteChargingSession({ asset: CKB_ASSET, mode: "continuous", requestedMinutes: 5 });
  assert.equal(fixed.initialCharge, SHANNONS_PER_CKB);
  assert.equal(continuous.initialCharge, SHANNONS_PER_CKB);
  assert.equal(fixed.channelFundingAmount, 105n * SHANNONS_PER_CKB);
  assert.equal(continuous.channelFundingAmount, 135n * SHANNONS_PER_CKB);
  const batteryLimited = quoteChargingSession({ asset: CKB_ASSET, mode: "fixed-time", requestedMinutes: 5, batteryMinutes: 2 });
  assert.equal(batteryLimited.requestedMinutes, 5);
  assert.equal(batteryLimited.channelFundingAmount, 102n * SHANNONS_PER_CKB);
});

test("funding never drops below the amount the merchant node auto-accepts", () => {
  const quote = quoteChargingSession({ asset: RUSD_ASSET, mode: "fixed-time", requestedMinutes: 1 });
  assert.equal(quote.channelFundingAmount, RUSD_ASSET.minimumChannelFunding);
});

test("rejects durations that are not whole positive minutes", () => {
  for (const requestedMinutes of [0, -1, 1.5, Number.NaN]) {
    assert.throws(
      () => quoteChargingSession({ asset: CKB_ASSET, mode: "fixed-time", requestedMinutes }),
      RangeError,
    );
  }
  assert.throws(
    () => quoteChargingSession({ asset: CKB_ASSET, mode: "fixed-time", requestedMinutes: MAX_REQUESTED_MINUTES + 1 }),
    /cannot exceed/,
  );
});

test("formats base units with the asset name", () => {
  assert.equal(formatAssetAmount(123_456_789_000n, CKB_ASSET), "1,234.56 CKB");
});
