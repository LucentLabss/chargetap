import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { InvalidChargingRequestError } from "./errors.ts";

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

export type UsernameDirectory = {
  claim(accountId: string, username: string): string;
  release(accountId: string): void;
  findAccountId(username: string): string | undefined;
  findUsername(accountId: string): string | undefined;
};

export function normalizeUsername(rawUsername: unknown): string {
  const username = typeof rawUsername === "string" ? rawUsername.trim().replace(/^@/, "").toLowerCase() : "";
  if (!USERNAME_PATTERN.test(username)) {
    throw new InvalidChargingRequestError("Usernames use 3 to 20 letters, digits or underscores");
  }
  return username;
}

export function createUsernameDirectory(options: { filePath?: string } = {}): UsernameDirectory {
  const accountIdByUsername = new Map<string, string>();
  const usernameByAccountId = new Map<string, string>();

  if (options.filePath && existsSync(options.filePath)) {
    const stored = JSON.parse(readFileSync(options.filePath, "utf8")) as Record<string, string>;
    for (const [username, accountId] of Object.entries(stored)) {
      accountIdByUsername.set(username, accountId);
      usernameByAccountId.set(accountId, username);
    }
  }

  function persist() {
    if (!options.filePath) return;
    mkdirSync(dirname(options.filePath), { recursive: true });
    writeFileSync(options.filePath, JSON.stringify(Object.fromEntries(accountIdByUsername), null, 2));
  }

  return {
    claim(accountId, rawUsername) {
      const username = normalizeUsername(rawUsername);
      const owner = accountIdByUsername.get(username);
      if (owner !== undefined && owner !== accountId) throw new InvalidChargingRequestError("That username is taken");
      const previous = usernameByAccountId.get(accountId);
      if (previous !== undefined) accountIdByUsername.delete(previous);
      accountIdByUsername.set(username, accountId);
      usernameByAccountId.set(accountId, username);
      persist();
      return username;
    },
    release(accountId) {
      const previous = usernameByAccountId.get(accountId);
      if (previous === undefined) return;
      accountIdByUsername.delete(previous);
      usernameByAccountId.delete(accountId);
      persist();
    },
    findAccountId: (username) => accountIdByUsername.get(username),
    findUsername: (accountId) => usernameByAccountId.get(accountId),
  };
}
