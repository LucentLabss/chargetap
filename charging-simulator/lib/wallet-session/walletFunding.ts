import { withAdjustedWalletBalance, type ChargingAsset, type WalletRepository } from "charging-app-api/core";

export function fundWallet(options: {
  walletRepository: WalletRepository;
  accountId: string;
  asset: ChargingAsset;
  wholeUnits: number;
}): void {
  const { walletRepository, accountId, asset, wholeUnits } = options;
  if (!Number.isInteger(wholeUnits) || wholeUnits < 1) {
    throw new RangeError("Funding amount must be a whole number of units");
  }
  const amount = BigInt(wholeUnits) * 10n ** BigInt(asset.decimals);
  const wallet = walletRepository.loadOrCreateWalletForAccount(accountId);
  walletRepository.saveWallet(withAdjustedWalletBalance(wallet, asset.id, amount));
}

export function saveWalletNodeRpcUrl(options: {
  walletRepository: WalletRepository;
  accountId: string;
  nodeRpcUrl: string | null;
}): void {
  const { walletRepository, accountId, nodeRpcUrl } = options;
  const wallet = walletRepository.loadOrCreateWalletForAccount(accountId);
  walletRepository.saveWallet({ ...wallet, nodeRpcUrl });
}
