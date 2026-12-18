/**
 * Connects the Router Fiber node to Booth A and Booth B over Docker LAN, opens public outbound channels, and prints backend/.env settings.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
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
const BOOTH_A_P2P_PORT = process.env.BOOTH_A_P2P_PORT || "8228";
const BOOTH_B_P2P_PORT = process.env.BOOTH_B_P2P_PORT || "8228";
const FIBER_DATA_DIR = process.env.FIBER_DATA_DIR?.trim() || "";
const FUNDING_CKB = BigInt(process.env.ROUTER_CHANNEL_FUNDING_CKB || "150");
const SHANNONS_PER_CKB = 100_000_000n;

function extractPeerIdFromFile(serviceName: string): string | undefined {
  if (!FIBER_DATA_DIR) return undefined;
  const peerFile = path.join(FIBER_DATA_DIR, serviceName, "peer_id");
  try {
    const content = fs.readFileSync(peerFile, "utf8").trim();
    return content || undefined;
  } catch {
    return undefined;
  }
}

function extractPeerIdFromLogs(serviceName: string): string | undefined {
  try {
    const logs = execFileSync("docker", ["compose", "logs", serviceName], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const matches = [...logs.matchAll(/PeerId\(([A-Za-z0-9]+)\)/g)];
    return matches[matches.length - 1]?.[1];
  } catch {
    return undefined;
  }
}

function resolvePeerId(
  info: RouterNodeInfo,
  envPeerId: string | undefined,
  dockerService: string,
): string | undefined {
  if (envPeerId?.trim()) return envPeerId.trim();
  for (const addr of info.addresses ?? []) {
    const marker = "/p2p/";
    const idx = addr.lastIndexOf(marker);
    if (idx !== -1) {
      return addr.slice(idx + marker.length);
    }
  }
  return extractPeerIdFromFile(dockerService) ?? extractPeerIdFromLogs(dockerService);
}

async function ensurePeerAndChannel(options: {
  routerRpc: ReturnType<typeof createFiberJsonRpcClient>;
  boothName: string;
  boothInfo: RouterNodeInfo;
  boothPeerId: string | undefined;
  lanIp: string;
  p2pPort: string;
  fundingShannons: bigint;
}): Promise<void> {
  const { routerRpc, boothName, boothInfo, boothPeerId, lanIp, p2pPort, fundingShannons } = options;
  const { peers } = await routerRpc.call<{ peers: RawPeer[] }>("list_peers");
  if (!peers.some((peer) => peer.pubkey === boothInfo.pubkey)) {
    if (!boothPeerId) {
      throw new Error(`Could not determine libp2p peer ID for ${boothName}; pass env override or check docker logs.`);
    }
    const lanAddress = `/ip4/${lanIp}/tcp/${p2pPort}/p2p/${boothPeerId}`;
    console.log(`Connecting Router -> ${boothName} at ${lanAddress}...`);
    await routerRpc.call("connect_peer", {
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
  const deadline = Date.now() + 20_000;
  for (;;) {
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
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        /waiting for peer to send Init|feature not found/i.test(message) &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        continue;
      }
      console.error(`Failed to open channel to ${boothName}: ${message}`);
      return;
    }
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

  const routerPeerId = resolvePeerId(routerInfo, process.env.ROUTER_PEER_ID, "fiber-node");
  const boothAPeerId = resolvePeerId(boothAInfo, process.env.BOOTH_A_PEER_ID, "fiber-booth-a");
  const boothBPeerId = resolvePeerId(boothBInfo, process.env.BOOTH_B_PEER_ID, "fiber-booth-b");

  console.log("=== ChargeTap 3-Node Topology ===");
  for (const [label, info, peerId] of [
    ["Router ", routerInfo, routerPeerId],
    ["Booth A", boothAInfo, boothAPeerId],
    ["Booth B", boothBInfo, boothBPeerId],
  ] as const) {
    const addr = encodeCkbFullAddress(info.default_funding_lock_script, "ckt");
    console.log(`${label}: pubkey=${info.pubkey}`);
    console.log(`         peerId=${peerId ?? "unknown"}`);
    console.log(`         fundingAddress=${addr}`);
  }
  console.log("");

  const fundingShannons = FUNDING_CKB * SHANNONS_PER_CKB;
  await ensurePeerAndChannel({
    routerRpc,
    boothName: "Booth A",
    boothInfo: boothAInfo,
    boothPeerId: boothAPeerId,
    lanIp: BOOTH_A_LAN_IP,
    p2pPort: BOOTH_A_P2P_PORT,
    fundingShannons,
  });
  await ensurePeerAndChannel({
    routerRpc,
    boothName: "Booth B",
    boothInfo: boothBInfo,
    boothPeerId: boothBPeerId,
    lanIp: BOOTH_B_LAN_IP,
    p2pPort: BOOTH_B_P2P_PORT,
    fundingShannons,
  });

  console.log("\n=== Paste into backend/.env ===");
  console.log(
    `FIBER_MERCHANT_P2P_ADDRESS=/ip4/127.0.0.1/tcp/8228/ws/p2p/${routerPeerId ?? "<router-peer-id>"}`,
  );
  console.log(`FIBER_MERCHANT_RPC_URL=${ROUTER_RPC_URL}`);
  console.log(`FIBER_BOOTH_A_RPC_URL=${BOOTH_A_RPC_URL}`);
  console.log(`FIBER_BOOTH_B_RPC_URL=${BOOTH_B_RPC_URL}`);
  console.log("FIBER_CURRENCY=Fibt");
}

main().catch((error) => {
  console.error("setup-router-channels failed:", error);
  process.exit(1);
});
