const PASSCODE_STORAGE_KEY = "chargetap.passcode.v1";
const PASSCODE_PATTERN = /^\d{6}$/;
const PBKDF2_ITERATIONS = 250_000;

export const PASSCODE_LENGTH = 6;

type StoredPasscode = { salt: string; hash: string; iterations: number };

export type PasscodeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function encodeHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeHex(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

async function deriveHash(passcode: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<string> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, 256);
  return encodeHex(new Uint8Array(bits));
}

function readStored(storage: PasscodeStorage): StoredPasscode | null {
  const raw = storage.getItem(PASSCODE_STORAGE_KEY);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredPasscode>;
    if (typeof parsed.salt === "string" && typeof parsed.hash === "string" && typeof parsed.iterations === "number") {
      return parsed as StoredPasscode;
    }
  } catch {
    return null;
  }
  return null;
}

export function isValidPasscode(passcode: string): boolean {
  return PASSCODE_PATTERN.test(passcode);
}

export function hasPasscode(storage: PasscodeStorage): boolean {
  return readStored(storage) !== null;
}

export async function setPasscode(storage: PasscodeStorage, passcode: string): Promise<void> {
  if (!isValidPasscode(passcode)) throw new Error(`The passcode must be ${PASSCODE_LENGTH} digits`);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await deriveHash(passcode, salt, PBKDF2_ITERATIONS);
  storage.setItem(PASSCODE_STORAGE_KEY, JSON.stringify({ salt: encodeHex(salt), hash, iterations: PBKDF2_ITERATIONS }));
}

export async function verifyPasscode(storage: PasscodeStorage, passcode: string): Promise<boolean> {
  const stored = readStored(storage);
  if (stored === null) return true;
  if (!isValidPasscode(passcode)) return false;
  return (await deriveHash(passcode, decodeHex(stored.salt), stored.iterations)) === stored.hash;
}

export function clearPasscode(storage: PasscodeStorage): void {
  storage.removeItem(PASSCODE_STORAGE_KEY);
}
