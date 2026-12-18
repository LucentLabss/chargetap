/**
 * Connects the Router Fiber node to Booth A and Booth B over Docker LAN, opens public outbound channels, and prints backend/.env settings.
 */
import process from "node:process";
import { encodeAmountAsHex } from "../src/fiber/channel/amounts.ts";
import { encodeCkbFullAddress } from "../src/fiber/channel/fundingAddress.ts";
import { createFiberJsonRpcClient } from "../src/fiber/channel/jsonRpcClient.ts";
import {
  interpretChannelState,
  type RawChannel,
  type RawNodeInfo,
  type RawPeer,
} from "../src/fiber/channel/rpcShapes.ts";

type RouterNodeInfo = RawNodeInfo & {
  addresses?: string[];
};

const ROUTER_RPC_URL = process.env.FIBER_MERCHANT_RPC_URL || "http://127.0.0.1:8227";
const BOOTH_A_RPC_URL = process.env.FIBER_BOOTH_A_RPC_URL || "http://127.0.0.1:8237";
const BOOTH_B_RPC_URL = process.env.FIBER_BOOTH_B_RPC_URL || "http://127.0.0.1:8247";
const BOOTH_A_LAN_IP = process.env.BOOTH_A_LAN_IP || "172.28.0.11";
const BOOTH_B_LAN_IP = process.env.BOOTH_B_LAN_IP || "172.28.0.12";
const FUNDING_CKB = BigInt(process.env.ROUTER_CHANNEL_FUNDING_CKB || "150");
const SHANNONS_PER_CKB = 100_000_000n;

function extractPeerId(info: RouterNodeInfo): string | undefined {
  for (const addr of info.addresses ?? []) {
    const marker = "/p2p/";
    const idx = addr.lastIndexOf(marker);
    if (idx !== -1) {
      return addr.slice(idx + marker.length);
    }
  }
  return undefined;
}

async function ensurePeerAndChannel(options: {
  routerRpc: ReturnType<typeof createFiberJsonRpcClient>;
  boothName: string;
  boothInfo: RouterNodeInfo;
  lanIp: string;
  fundingShannons: bigint;
}): Promise<void> {
  const { routerRpc, boothName, boothInfo, lanIp, fundingShannons } = options;
  const { peers } = await routerRpc.call<{ peers: RawPeer[] }>("list_peers");
  if (!peers.some((peer) => peer.pubkey === boothInfo.pubkey)) {
    const peerId = extractPeerId(boothInfo) ?? boothInfo.pubkey;
    const lanAddress = `/ip4/${lanIp}/tcp/8228/p2p/${peerId}`;
    console.log(`Connecting Router -> ${boothName} at ${lanAddress}...`);
    await routerRpc.call("connect_peer", {
      pubkey: boothInfo.pubkey,
      address: lanAddress,
      save: true,
    });
  } else {
    console.log(`Router already peered with ${boothName}.`);
  }

  const { channels } = await routerRpc.call<{ channels: RawChannel[] }>("list_channels", {
    pubkey: boothInfo.pubkey,
  });
  const activeChannel = channels.find(
    (ch) => interpretChannelState(ch.state) !== "closed",
  );
  if (activeChannel) {
    const channelState = interpretChannelState(activeChannel.state);
    console.log(
      `Router -> ${boothName} channel already exists (${activeChannel.channel_id}, state=${channelState}).`,
    );
    return;
  }

  console.log(
    `Opening public channel Router -> ${boothName} (${(fundingShannons / SHANNONS_PER_CKB).toString()} CKB)...`,
  );
  try {
    const opened = await routerRpc.call<{ temporary_channel_id: string }>("open_channel", {
      pubkey: boothInfo.pubkey,
      funding_amount: encodeAmountAsHex(fundingShannons),
      public: true,
      one_way: false,
    });
    console.log(
      `Channel open requested for ${boothName} (tempId=${opened.temporary_channel_id}). Wait ~30-60s for CKB confirmation.`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to open channel to ${boothName}: ${message}`);
  }
}

async function main(): Promise<void> {
  const routerRpc = createFiberJsonRpcClient({ endpointUrl: ROUTER_RPC_URL });
  const boothARpc = createFiberJsonRpcClient({ endpointUrl: BOOTH_A_RPC_URL });
  const boothBRpc = createFiberJsonRpcClient({ endpointUrl: BOOTH_B_RPC_URL });

  const [routerInfo, boothAInfo, boothBInfo] = await Promise.all([
    routerRpc.call<RouterNodeInfo>("node_info"),
    boothARpc.call<RouterNodeInfo>("node_info"),
    boothBRpc.call<RouterNodeInfo>("node_info"),
  ]);

  console.log("=== ChargeTap 3-Node Topology ===");
  for (const [label, info] of [
    ["Router ", routerInfo],
    ["Booth A", boothAInfo],
    ["Booth B", boothBInfo],
  ] as const) {
    const addr = encodeCkbFullAddress(info.default_funding_lock_script, "ckt");
    console.log(`${label}: pubkey=${info.pubkey}`);
    console.log(`         fundingAddress=${addr}`);
  }
  console.log("");

  const fundingShannons = FUNDING_CKB * SHANNONS_PER_CKB;
  await ensurePeerAndChannel({
    routerRpc,
    boothName: "Booth A",
    boothInfo: boothAInfo,
    lanIp: BOOTH_A_LAN_IP,
    fundingShannons,
  });
  await ensurePeerAndChannel({
    routerRpc,
    boothName: "Booth B",
    boothInfo: boothBInfo,
    lanIp: BOOTH_B_LAN_IP,
    fundingShannons,
  });

  const routerPeerId = extractPeerId(routerInfo) ?? "<router-peer-id>";
  console.log("\n=== Paste into backend/.env ===");
  console.log(`FIBER_MERCHANT_P2P_ADDRESS=/ip4/127.0.0.1/tcp/8228/ws/p2p/${routerPeerId}`);
  console.log(`FIBER_MERCHANT_RPC_URL=${ROUTER_RPC_URL}`);
  console.log(`FIBER_BOOTH_A_RPC_URL=${BOOTH_A_RPC_URL}`);
  console.log(`FIBER_BOOTH_B_RPC_URL=${BOOTH_B_RPC_URL}`);
  console.log("FIBER_CURRENCY=Fibt");
}

main().catch((error) => {
  console.error("setup-router-channels failed:", error);
  process.exit(1);
});
