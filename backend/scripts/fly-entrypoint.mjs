/**
 * Multi-process entrypoint for running Router, Booth A, Booth B Fiber nodes and the ChargeTap backend on a single Fly.io Machine.
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { encodeCkbFullAddress } from "../dist/fiber/channel/fundingAddress.js";

const FIBER_TEMPLATE =
  process.env.FIBER_CONFIG_TEMPLATE || "/usr/local/share/fiber/config/testnet/config.yml";
const DATA_DIR = process.env.FIBER_DATA_DIR || "/data";
const BACKEND_ENTRY = "/app/dist/index.js";

const NODES = [
  {
    name: "fiber-node",
    label: "Router ",
    p2pAddr: "/ip4/0.0.0.0/tcp/8228",
    rpcAddr: "127.0.0.1:8227",
    rpcPort: 8227,
    keyEnv: "FLY_ROUTER_CKB_KEY",
    keyB64Env: "FLY_ROUTER_CKB_KEY_B64",
    isRouter: true,
  },
  {
    name: "fiber-booth-a",
    label: "Booth A",
    p2pAddr: "/ip4/127.0.0.1/tcp/8238",
    rpcAddr: "127.0.0.1:8237",
    rpcPort: 8237,
    keyEnv: "FLY_BOOTH_A_CKB_KEY",
    keyB64Env: "FLY_BOOTH_A_CKB_KEY_B64",
    isRouter: false,
  },
  {
    name: "fiber-booth-b",
    label: "Booth B",
    p2pAddr: "/ip4/127.0.0.1/tcp/8248",
    rpcAddr: "127.0.0.1:8247",
    rpcPort: 8247,
    keyEnv: "FLY_BOOTH_B_CKB_KEY",
    keyB64Env: "FLY_BOOTH_B_CKB_KEY_B64",
    isRouter: false,
  },
];

function patchFiberConfig(rawYaml, node) {
  const lines = rawYaml.split(/\r?\n/);
  const out = [];
  let section = "";
  const hasMinFunding = /^\s*open_channel_auto_accept_min_ckb_funding_amount\s*:/m.test(rawYaml);
  const hasFeeRate = /^\s*tlc_fee_proportional_millionths\s*:/m.test(rawYaml);

  for (const line of lines) {
    if (/^[a-zA-Z0-9_-]+:\s*$/.test(line)) {
      section = line.trim().slice(0, -1);
      out.push(line);
      continue;
    }
    if (section === "fiber" && /^  listening_addr:\s*/.test(line)) {
      out.push(`  listening_addr: "${node.p2pAddr}"`);
      continue;
    }
    if (section === "rpc" && /^  listening_addr:\s*/.test(line)) {
      out.push(`  listening_addr: "${node.rpcAddr}"`);
      continue;
    }
    if (section === "fiber" && /^  chain:\s*/.test(line)) {
      out.push(line);
      if (!hasMinFunding) {
        out.push("  open_channel_auto_accept_min_ckb_funding_amount: 100000000");
      }
      if (node.isRouter && !hasFeeRate) {
        out.push("  tlc_fee_proportional_millionths: 0");
      }
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

function ensureNodeFiles(node) {
  const baseDir = path.join(DATA_DIR, node.name);
  const ckbDir = path.join(baseDir, "ckb");
  fs.mkdirSync(ckbDir, { recursive: true });

  const keyPath = path.join(ckbDir, "key");
  const secretKeyB64 = process.env[node.keyB64Env]?.trim();
  const secretKey = process.env[node.keyEnv]?.trim();
  if (!fs.existsSync(keyPath)) {
    if (secretKeyB64) {
      fs.writeFileSync(keyPath, Buffer.from(secretKeyB64, "base64"), { mode: 0o600 });
    } else {
      const keyValue = secretKey || crypto.randomBytes(32).toString("hex");
      fs.writeFileSync(keyPath, keyValue, { mode: 0o600 });
    }
  }
  fs.chmodSync(keyPath, 0o600);

  const configPath = path.join(baseDir, "config.yml");
  const sourceYaml = fs.existsSync(configPath)
    ? fs.readFileSync(configPath, "utf8")
    : fs.readFileSync(FIBER_TEMPLATE, "utf8");
  fs.writeFileSync(configPath, patchFiberConfig(sourceYaml, node));

  return { baseDir, configPath };
}

async function fetchNodeInfo(rpcPort) {
  const response = await fetch(`http://127.0.0.1:${rpcPort}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node_info", params: [] }),
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error || !payload.result) {
    throw new Error(payload.error?.message || "Missing node_info result");
  }
  return payload.result;
}

async function waitForNodeReady(node, peerIdPath, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const info = await fetchNodeInfo(node.rpcPort);
      const peerId = fs.existsSync(peerIdPath)
        ? fs.readFileSync(peerIdPath, "utf8").trim()
        : undefined;
      if (info && peerId) {
        return { info, peerId };
      }
    } catch {
      // Retry until node finishes starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`Timed out waiting for ${node.name} on 127.0.0.1:${node.rpcPort}`);
}

function attachPrefixedOutput(child, prefix, onLine) {
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue;
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let newlineIdx;
      while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        if (line.trim() !== "") {
          console.log(`[${prefix}] ${line}`);
        }
        onLine?.(line);
      }
    });
  }
}

async function main() {
  if (!process.env.FIBER_SECRET_KEY_PASSWORD?.trim()) {
    console.error("FIBER_SECRET_KEY_PASSWORD must be set before starting.");
    process.exit(1);
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });

  const children = [];
  let shuttingDown = false;
  let backendChild = null;

  const stopAll = async (exitCode) => {
    if (shuttingDown) return;
    shuttingDown = true;

    if (backendChild && backendChild.exitCode === null) {
      backendChild.kill("SIGTERM");
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 5_000);
        backendChild.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    for (const child of children) {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
      }
    }
    await Promise.all(
      children.map(
        (child) =>
          new Promise((resolve) => {
            if (child.exitCode !== null) return resolve();
            const timer = setTimeout(resolve, 5_000);
            child.once("exit", () => {
              clearTimeout(timer);
              resolve();
            });
          }),
      ),
    );
    process.exit(exitCode);
  };

  process.on("SIGTERM", () => void stopAll(0));
  process.on("SIGINT", () => void stopAll(0));

  const readyPromises = [];
  for (const node of NODES) {
    const { baseDir, configPath } = ensureNodeFiles(node);
    const peerIdPath = path.join(baseDir, "peer_id");
    const child = spawn("fnn", ["-d", baseDir, "-c", configPath], {
      env: {
        ...process.env,
        RUST_LOG: process.env.RUST_LOG || "info",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);

    attachPrefixedOutput(child, node.name, (line) => {
      const match = /PeerId\(([A-Za-z0-9]+)\)/.exec(line);
      if (match?.[1]) {
        fs.writeFileSync(peerIdPath, `${match[1]}\n`);
      }
    });

    child.once("exit", (code, signal) => {
      if (!shuttingDown) {
        console.error(
          `[${node.name}] exited unexpectedly (code=${code}, signal=${signal}); stopping supervisor.`,
        );
        void stopAll(code || 1);
      }
    });

    readyPromises.push(
      waitForNodeReady(node, peerIdPath).then((res) => ({ node, ...res })),
    );
  }

  const readyNodes = await Promise.all(readyPromises);
  const currency = process.env.FIBER_CURRENCY?.trim() || "Fibt";
  const prefix = currency === "Fibb" ? "ckb" : "ckt";

  console.log("=== ChargeTap Fly 3-Node Topology ===");
  for (const { node, info, peerId } of readyNodes) {
    const addr = encodeCkbFullAddress(info.default_funding_lock_script, prefix);
    console.log(`${node.label}: pubkey=${info.pubkey}`);
    console.log(`         peerId=${peerId}`);
    console.log(`         fundingAddress=${addr}`);
  }

  const routerEntry = readyNodes.find((entry) => entry.node.isRouter);
  const publicHost =
    process.env.FLY_PUBLIC_HOST?.trim() ||
    (process.env.FLY_APP_NAME?.trim()
      ? `${process.env.FLY_APP_NAME.trim()}.fly.dev`
      : "127.0.0.1");
  const wssPort = process.env.FIBER_PUBLIC_WSS_PORT?.trim() || "8443";
  const merchantP2pAddress =
    process.env.FIBER_MERCHANT_P2P_ADDRESS?.trim() ||
    `/dns4/${publicHost}/tcp/${wssPort}/wss/p2p/${routerEntry.peerId}`;

  console.log(`[fly-entrypoint] FIBER_MERCHANT_P2P_ADDRESS=${merchantP2pAddress}`);

  backendChild = spawn("node", [BACKEND_ENTRY], {
    env: {
      ...process.env,
      DB_PATH: process.env.DB_PATH || path.join(DATA_DIR, "chargetap.db"),
      FIBER_CURRENCY: currency,
      FIBER_MERCHANT_P2P_ADDRESS: merchantP2pAddress,
      FIBER_MERCHANT_RPC_URL: "http://127.0.0.1:8227",
      FIBER_BOOTH_A_RPC_URL: "http://127.0.0.1:8237",
      FIBER_BOOTH_B_RPC_URL: "http://127.0.0.1:8247",
    },
    stdio: "inherit",
  });

  backendChild.once("exit", (code, signal) => {
    if (!shuttingDown) {
      console.error(
        `[backend] exited unexpectedly (code=${code}, signal=${signal}); stopping supervisor.`,
      );
      void stopAll(code || 1);
    }
  });
}

main().catch((error) => {
  console.error("[fly-entrypoint] Fatal error:", error);
  process.exit(1);
});
