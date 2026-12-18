import assert from "node:assert/strict";
import test from "node:test";
import { readLatestChannelFundingTransactionHash } from "../../src/fiber/channel/channelFundingTransaction.ts";

const HASH_A = `0x${"a".repeat(64)}`;
const HASH_B = `0x${"b".repeat(64)}`;

function clientReturning(channels: unknown[]) {
  return { call: async () => ({ channels }), callWithPositionalParameters: async () => ({ channels }) } as never;
}

test("reads the funding transaction hash of the newest ready channel", async () => {
  const hash = await readLatestChannelFundingTransactionHash(
    clientReturning([
      { state: { state_name: "CHANNEL_READY" }, created_at: "0x10", channel_outpoint: `${HASH_A}00000000` },
      { state: { state_name: "CHANNEL_READY" }, created_at: "0x20", channel_outpoint: `${HASH_B}01000000` },
      { state: { state_name: "NEGOTIATING_FUNDING" }, created_at: "0x30", channel_outpoint: `0x${"c".repeat(64)}00000000` },
    ]),
  );
  assert.equal(hash, HASH_B);
});

test("returns null when no ready channel has an outpoint", async () => {
  assert.equal(await readLatestChannelFundingTransactionHash(clientReturning([{ state: "ChannelReady" }])), null);
});
