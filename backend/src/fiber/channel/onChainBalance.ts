import { decodeAmountFromRpc } from "./amounts.ts";
import type { FiberJsonRpcClient } from "./jsonRpcClient.ts";
import type { ChargingAsset, ScriptDescriptor } from "./types.ts";

const CELLS_PAGE_SIZE = "0x64";
const UDT_AMOUNT_BYTE_LENGTH = 16;

type RawCellsCapacity = { capacity: string };

type RawCell = { output_data: string | null };

type RawCellsPage = { objects: RawCell[]; last_cursor: string };

function decodeUdtAmount(outputData: string | null): bigint {
  const digits = (outputData ?? "0x").slice(2);
  if (digits.length < UDT_AMOUNT_BYTE_LENGTH * 2) return 0n;
  const littleEndianBytes = digits.slice(0, UDT_AMOUNT_BYTE_LENGTH * 2).match(/../g)!;
  return BigInt(`0x${littleEndianBytes.reverse().join("")}`);
}

async function sumUdtCells(indexerClient: FiberJsonRpcClient, lockScript: ScriptDescriptor, udtTypeScript: ScriptDescriptor) {
  const searchKey = { script: lockScript, script_type: "lock", filter: { script: udtTypeScript }, with_data: true };
  let total = 0n;
  let afterCursor: string | undefined;
  for (;;) {
    const page: RawCellsPage = await indexerClient.callWithPositionalParameters<RawCellsPage>("get_cells", [
      searchKey,
      "asc",
      CELLS_PAGE_SIZE,
      ...(afterCursor === undefined ? [] : [afterCursor]),
    ]);
    total += page.objects.reduce((sum, cell) => sum + decodeUdtAmount(cell.output_data), 0n);
    if (page.objects.length < Number(CELLS_PAGE_SIZE)) return total;
    afterCursor = page.last_cursor;
  }
}

export async function readOnChainBalance(options: {
  indexerClient: FiberJsonRpcClient;
  lockScript: ScriptDescriptor;
  asset: ChargingAsset;
}): Promise<bigint> {
  const { indexerClient, lockScript, asset } = options;
  if (asset.udtTypeScript) return sumUdtCells(indexerClient, lockScript, asset.udtTypeScript);
  const { capacity } = await indexerClient.call<RawCellsCapacity>("get_cells_capacity", {
    script: lockScript,
    script_type: "lock",
  });
  return decodeAmountFromRpc(capacity);
}
