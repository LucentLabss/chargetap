import type { FiberJsonRpcClient } from "@fiber/wallet";
import type { NodeKeys } from "./walletSeed";

export type BrowserFiberNode = {
  rpcClient: FiberJsonRpcClient;
  stop(): Promise<void>;
};

export type BrowserFiberNodeOptions = {
  keys: NodeKeys;
  ckbRpcUrl: string;
  bootnodeAddresses: readonly string[];
};

export const TESTNET_BOOTNODE_ADDRESSES: readonly string[] = [
  "/dns4/thrall.fiber.channel/tcp/443/wss/p2p/Qmes1EBD4yNo9Ywkfe6eRw9tG1nVNGLDmMud1xJMsoYFKy",
  "/dns4/onyxia.fiber.channel/tcp/443/wss/p2p/QmdyQWjPtbK4NWWsvy8s69NGJaQULwgeQDT5ZpNDrTNaeV",
];

const BROWSER_LISTENING_ADDRESS = "/ip4/127.0.0.1/tcp/8228";

const ANNOUNCE_LISTENING_ADDRESS_LINE = /^(\s*announce_listening_addr:).*$/m;

function disableListeningAddressAnnouncement(configYaml: string): string {
  if (!ANNOUNCE_LISTENING_ADDRESS_LINE.test(configYaml)) {
    throw new Error("The bundled Fiber configuration has no announce_listening_addr setting");
  }
  return configYaml.replace(ANNOUNCE_LISTENING_ADDRESS_LINE, "$1 false");
}

export class BrowserNotIsolatedError extends Error {
  constructor() {
    super("This page is not cross-origin isolated, so the in-browser Fiber node cannot start");
    this.name = "BrowserNotIsolatedError";
  }
}

export async function startBrowserFiberNode(options: BrowserFiberNodeOptions): Promise<BrowserFiberNode> {
  const { keys, ckbRpcUrl, bootnodeAddresses } = options;
  if (!window.crossOriginIsolated) throw new BrowserNotIsolatedError();

  const [{ Fiber }, { parseDocument }] = await Promise.all([import("@nervosnetwork/fiber-js"), import("yaml")]);
  const fiber = new Fiber();
  const config = parseDocument(fiber.getDefaultConfig("testnet", ckbRpcUrl), { schema: "failsafe" });
  config.setIn(["fiber", "listening_addr"], BROWSER_LISTENING_ADDRESS);
  config.setIn(["fiber", "bootnode_addrs"], [...bootnodeAddresses]);

  await fiber.start(
    disableListeningAddressAnnouncement(config.toString({ lineWidth: 0 })),
    keys.fiberSecretKey,
    keys.ckbSecretKey,
    undefined,
    "info",
    keys.databasePrefix,
  );

  return {
    rpcClient: {
      call: (method, parameters) => fiber.invokeCommand(method, parameters === undefined ? [] : [parameters]),
      callWithPositionalParameters: (method, parameters) => fiber.invokeCommand(method, parameters),
    },
    stop: () => fiber.stop(),
  };
}
