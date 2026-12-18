import type { FiberJsonRpcClient } from "./jsonRpcClient.ts";
import { interpretChannelState } from "./rpcShapes.ts";

type ListedChannel = {
  state: Parameters<typeof interpretChannelState>[0];
  created_at?: string | number;
  channel_outpoint?: string | { tx_hash?: string } | null;
};

const OUTPOINT_HEX = /^0x([0-9a-f]{64})[0-9a-f]{8}$/i;

function readTransactionHash(outpoint: ListedChannel["channel_outpoint"]): string | null {
  if (!outpoint) return null;
  if (typeof outpoint === "object") return outpoint.tx_hash && /^0x[0-9a-f]{64}$/i.test(outpoint.tx_hash) ? outpoint.tx_hash : null;
  const match = OUTPOINT_HEX.exec(outpoint);
  return match ? `0x${match[1]}` : null;
}

export async function readLatestChannelFundingTransactionHash(rpcClient: FiberJsonRpcClient): Promise<string | null> {
  const { channels } = await rpcClient.call<{ channels: ListedChannel[] }>("list_channels", {});
  const ready = channels
    .filter((channel) => interpretChannelState(channel.state) === "ready")
    .sort((earlier, later) => Number(BigInt(later.created_at ?? 0) - BigInt(earlier.created_at ?? 0)));
  for (const channel of ready) {
    const hash = readTransactionHash(channel.channel_outpoint);
    if (hash) return hash;
  }
  return null;
}
