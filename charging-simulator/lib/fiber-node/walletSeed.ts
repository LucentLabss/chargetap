const WALLET_SEED_STORAGE_KEY = "chargetap.wallet.seed.v1";
const RECOVERY_KEY_PATTERN = /^[0-9a-f]{64}$/;
const FIBER_KEY_DOMAIN = 0x01;
const CKB_KEY_DOMAIN = 0x02;
const DATABASE_DOMAIN = 0x03;
const DATABASE_FINGERPRINT_BYTES = 4;

export type WalletSeedStorage = Pick<Storage, "getItem" | "setItem">;

export type NodeKeys = {
  fiberSecretKey: Uint8Array;
  ckbSecretKey: Uint8Array;
  databasePrefix: string;
};

function encodeHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g)!.map((pair) => parseInt(pair, 16)));
}

async function deriveSecret(seed: Uint8Array, domain: number): Promise<Uint8Array> {
  const input = new Uint8Array(seed.length + 1);
  input.set(seed);
  input[seed.length] = domain;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
}

export function isValidRecoveryKey(recoveryKey: string): boolean {
  return RECOVERY_KEY_PATTERN.test(recoveryKey);
}

export function loadOrCreateRecoveryKey(storage: WalletSeedStorage): string {
  const stored = storage.getItem(WALLET_SEED_STORAGE_KEY);
  if (stored !== null && isValidRecoveryKey(stored)) return stored;
  const recoveryKey = encodeHex(crypto.getRandomValues(new Uint8Array(32)));
  storage.setItem(WALLET_SEED_STORAGE_KEY, recoveryKey);
  return recoveryKey;
}

export function replaceRecoveryKey(storage: WalletSeedStorage, recoveryKey: string): void {
  const normalized = recoveryKey.trim().toLowerCase();
  if (!isValidRecoveryKey(normalized)) throw new RangeError("A recovery key is 64 hexadecimal characters");
  storage.setItem(WALLET_SEED_STORAGE_KEY, normalized);
}

export async function deriveNodeKeys(recoveryKey: string): Promise<NodeKeys> {
  const seed = decodeHex(recoveryKey);
  const [fiberSecretKey, ckbSecretKey, fingerprint] = await Promise.all([
    deriveSecret(seed, FIBER_KEY_DOMAIN),
    deriveSecret(seed, CKB_KEY_DOMAIN),
    deriveSecret(seed, DATABASE_DOMAIN),
  ]);
  return {
    fiberSecretKey,
    ckbSecretKey,
    databasePrefix: `/chargetap-${encodeHex(fingerprint.slice(0, DATABASE_FINGERPRINT_BYTES))}`,
  };
}
