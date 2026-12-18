import type { ScriptDescriptor } from "./types.ts";

export type CkbNetworkPrefix = "ckb" | "ckt";

const BECH32_ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M_CONSTANT = 0x2bc830a3;
const FULL_ADDRESS_FORMAT_TYPE = 0x00;
const HASH_TYPE_CODES: Record<string, number> = { data: 0x00, type: 0x01, data1: 0x02, data2: 0x04 };
const CHECKSUM_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function computePolymod(values: number[]): number {
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    CHECKSUM_GENERATORS.forEach((generator, bit) => {
      if ((top >>> bit) & 1) checksum ^= generator;
    });
  }
  return checksum >>> 0;
}

function expandHumanReadablePart(prefix: string): number[] {
  const codes = [...prefix].map((character) => character.charCodeAt(0));
  return [...codes.map((code) => code >>> 5), 0, ...codes.map((code) => code & 31)];
}

function convertBytesToFiveBitGroups(bytes: number[]): number[] {
  const groups: number[] = [];
  let accumulator = 0;
  let bitCount = 0;
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte;
    bitCount += 8;
    while (bitCount >= 5) {
      bitCount -= 5;
      groups.push((accumulator >>> bitCount) & 31);
    }
    accumulator &= (1 << bitCount) - 1;
  }
  if (bitCount > 0) groups.push((accumulator << (5 - bitCount)) & 31);
  return groups;
}

function decodeHexBytes(hex: string): number[] {
  const digits = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (digits.length % 2 !== 0 || /[^0-9a-fA-F]/.test(digits)) throw new RangeError(`Invalid hex value ${hex}`);
  return digits.length === 0 ? [] : digits.match(/../g)!.map((pair) => parseInt(pair, 16));
}

export function encodeCkbFullAddress(lockScript: ScriptDescriptor, networkPrefix: CkbNetworkPrefix): string {
  const hashTypeCode = HASH_TYPE_CODES[lockScript.hash_type];
  if (hashTypeCode === undefined) throw new RangeError(`Unknown script hash type ${lockScript.hash_type}`);
  const payload = [
    FULL_ADDRESS_FORMAT_TYPE,
    ...decodeHexBytes(lockScript.code_hash),
    hashTypeCode,
    ...decodeHexBytes(lockScript.args),
  ];
  const dataGroups = convertBytesToFiveBitGroups(payload);
  const checksumInput = [...expandHumanReadablePart(networkPrefix), ...dataGroups, 0, 0, 0, 0, 0, 0];
  const checksum = computePolymod(checksumInput) ^ BECH32M_CONSTANT;
  const checksumGroups = Array.from({ length: 6 }, (_, index) => (checksum >>> (5 * (5 - index))) & 31);
  const encodedGroups = [...dataGroups, ...checksumGroups].map((group) => BECH32_ALPHABET[group]).join("");
  return `${networkPrefix}1${encodedGroups}`;
}

export function resolveNetworkPrefixForInvoiceCurrency(invoiceCurrency: string): CkbNetworkPrefix {
  return invoiceCurrency === "Fibb" ? "ckb" : "ckt";
}
