import type { Wallet } from "./types";

export function readWalletBalance(wallet: Wallet, assetId: string): bigint {
  return BigInt(wallet.balances[assetId] ?? "0");
}

export function withAdjustedWalletBalance(wallet: Wallet, assetId: string, change: bigint): Wallet {
  const adjustedBalance = readWalletBalance(wallet, assetId) + change;
  if (adjustedBalance < 0n) throw new RangeError(`Wallet has insufficient ${assetId} balance`);
  return { ...wallet, balances: { ...wallet.balances, [assetId]: adjustedBalance.toString() } };
}
