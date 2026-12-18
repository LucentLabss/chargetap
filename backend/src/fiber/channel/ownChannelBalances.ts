import { decodeAmountFromRpc } from "./amounts.ts";
import type { FiberJsonRpcClient } from "./jsonRpcClient.ts";
import { channelFundsAsset, interpretChannelState, type RawChannel } from "./rpcShapes.ts";
import type { ChargingAsset } from "./types.ts";

export async function readOwnChannelBalances(options: {
  rpcClient: FiberJsonRpcClient;
  assets: readonly ChargingAsset[];
}): Promise<Record<string, bigint>> {
  const { rpcClient, assets } = options;
  const { channels } = await rpcClient.call<{ channels: RawChannel[] }>("list_channels", {});
  const balances: Record<string, bigint> = Object.fromEntries(assets.map((asset) => [asset.id, 0n]));
  for (const channel of channels) {
    if (interpretChannelState(channel.state) !== "ready") continue;
    const asset = assets.find((candidate) => channelFundsAsset(channel, candidate));
    if (asset) balances[asset.id] = balances[asset.id]! + decodeAmountFromRpc(channel.local_balance ?? 0);
  }
  return balances;
}
