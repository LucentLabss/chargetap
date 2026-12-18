import { decodeAmountFromRpc } from "./amounts.ts";
import type { FiberJsonRpcClient } from "./jsonRpcClient.ts";
import type { ChargingAsset, ScriptDescriptor } from "./types.ts";

export type FundingKind = "deposit" | "channel-refund";

export type FundingHistoryEntry = {
  transactionHash: string;
  kind: FundingKind;
  assetId: string;
  amount: bigint;
  timestampMs: number | null;
};

type RawOutPoint = { tx_hash: string; index: string };

type RawTransaction = {
  transaction: {
    inputs: Array<{ previous_output: RawOutPoint }>;
    outputs: Array<{ capacity: string; lock: ScriptDescriptor; type: ScriptDescriptor | null }>;
    outputs_data: string[];
  };
  tx_status: { status: string; block_hash: string | null };
};

type RawIndexedTransactions = { objects: Array<{ tx_hash: string }> };

type RawHeader = { timestamp: string };

const DEFAULT_HISTORY_LIMIT = 20;
const UDT_AMOUNT_HEX_LENGTH = 32;

function isSameScript(left: ScriptDescriptor | null, right: ScriptDescriptor | null): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.code_hash.toLowerCase() === right.code_hash.toLowerCase() &&
    left.hash_type === right.hash_type &&
    left.args.toLowerCase() === right.args.toLowerCase()
  );
}

function decodeUdtAmount(outputData: string): bigint {
  const digits = outputData.slice(2);
  if (digits.length < UDT_AMOUNT_HEX_LENGTH) return 0n;
  const bytes = digits.slice(0, UDT_AMOUNT_HEX_LENGTH).match(/../g)!;
  return BigInt(`0x${bytes.reverse().join("")}`);
}

function sumReceivedAmount(transaction: RawTransaction["transaction"], lockScript: ScriptDescriptor, asset: ChargingAsset) {
  let received = 0n;
  transaction.outputs.forEach((output, index) => {
    if (!isSameScript(output.lock, lockScript)) return;
    if (asset.udtTypeScript) {
      if (isSameScript(output.type, asset.udtTypeScript)) received += decodeUdtAmount(transaction.outputs_data[index] ?? "0x");
    } else if (output.type === null) {
      received += decodeAmountFromRpc(output.capacity);
    }
  });
  return received;
}

export async function readFundingHistory(options: {
  rpcClient: FiberJsonRpcClient;
  lockScript: ScriptDescriptor;
  assets: readonly ChargingAsset[];
  limit?: number;
}): Promise<FundingHistoryEntry[]> {
  const { rpcClient, lockScript, assets, limit = DEFAULT_HISTORY_LIMIT } = options;
  const transactionsByHash = new Map<string, Promise<RawTransaction>>();

  function readTransaction(transactionHash: string): Promise<RawTransaction> {
    let lookup = transactionsByHash.get(transactionHash);
    if (!lookup) {
      lookup = rpcClient.callWithPositionalParameters<RawTransaction>("get_transaction", [transactionHash]);
      transactionsByHash.set(transactionHash, lookup);
    }
    return lookup;
  }

  async function readInputLocks(transaction: RawTransaction["transaction"]): Promise<ScriptDescriptor[]> {
    return Promise.all(
      transaction.inputs.map(async ({ previous_output }) => {
        const source = await readTransaction(previous_output.tx_hash);
        return source.transaction.outputs[Number(previous_output.index)]!.lock;
      }),
    );
  }

  async function readTimestampMs(blockHash: string | null): Promise<number | null> {
    if (!blockHash) return null;
    const header = await rpcClient.callWithPositionalParameters<RawHeader | null>("get_header", [blockHash]);
    return header ? Number(BigInt(header.timestamp)) : null;
  }

  const { objects } = await rpcClient.callWithPositionalParameters<RawIndexedTransactions>("get_transactions", [
    { script: lockScript, script_type: "lock", group_by_transaction: true },
    "desc",
    `0x${limit.toString(16)}`,
  ]);

  const entries = await Promise.all(
    objects.map(async ({ tx_hash: transactionHash }): Promise<FundingHistoryEntry[]> => {
      const raw = await readTransaction(transactionHash);
      if (raw.tx_status.status !== "committed") return [];
      const inputLocks = await readInputLocks(raw.transaction);
      if (inputLocks.some((inputLock) => isSameScript(inputLock, lockScript))) return [];
      const kind: FundingKind = inputLocks.every((inputLock) => inputLock.code_hash === lockScript.code_hash)
        ? "deposit"
        : "channel-refund";
      const timestampMs = await readTimestampMs(raw.tx_status.block_hash);
      return assets
        .map((asset) => ({ asset, amount: sumReceivedAmount(raw.transaction, lockScript, asset) }))
        .filter(({ amount }) => amount > 0n)
        .map(({ asset, amount }) => ({ transactionHash, kind, assetId: asset.id, amount, timestampMs }));
    }),
  );
  return entries.flat();
}
