import type { FiberJsonRpcClient } from "@fiber/wallet";

declare global {
  interface Window {
    chargetapFiberRpcOverride?: FiberJsonRpcClient;
  }
}

export {};
