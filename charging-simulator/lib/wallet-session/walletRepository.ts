import { ACCEPTED_CHARGING_ASSETS, type Wallet, type WalletRepository } from "charging-app-api/core";

const WALLETS_STORAGE_KEY = "chargetap.wallets.v1";

type StorageReaderWriter = Pick<Storage, "getItem" | "setItem">;
type WalletsByAccountId = Record<string, Wallet>;

function createEmptyWallet(accountId: string): Wallet {
  const balances = Object.fromEntries(ACCEPTED_CHARGING_ASSETS.map((asset) => [asset.id, "0"]));
  return { id: `wallet-${accountId}`, accountId, nodeRpcUrl: null, balances };
}

export function createLocalStorageWalletRepository(
  storage: StorageReaderWriter = window.localStorage,
): WalletRepository {
  function readAllWallets(): WalletsByAccountId {
    const stored = storage.getItem(WALLETS_STORAGE_KEY);
    return stored ? (JSON.parse(stored) as WalletsByAccountId) : {};
  }

  function saveWallet(wallet: Wallet) {
    storage.setItem(WALLETS_STORAGE_KEY, JSON.stringify({ ...readAllWallets(), [wallet.accountId]: wallet }));
  }

  return {
    loadOrCreateWalletForAccount(accountId) {
      const existingWallet = readAllWallets()[accountId];
      if (existingWallet) return existingWallet;
      const newWallet = createEmptyWallet(accountId);
      saveWallet(newWallet);
      return newWallet;
    },
    saveWallet,
  };
}
