/**
 * SQLite-backed UsernameDirectory with one-time migration from legacy JSON username files.
 */
import { existsSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { InvalidChargingRequestError } from "./errors.ts";
import { normalizeUsername, type UsernameDirectory } from "./usernameDirectory.ts";

export function createSqliteUsernameDirectory(
  db: DatabaseSync,
  options: { legacyFilePath?: string } = {},
): UsernameDirectory {
  db.exec(`
    CREATE TABLE IF NOT EXISTS charging_usernames (
      username TEXT PRIMARY KEY,
      account_id TEXT NOT NULL UNIQUE,
      updated_at_ms INTEGER NOT NULL
    );
  `);

  const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM charging_usernames").get() as {
    cnt: number;
  };
  if (countRow.cnt === 0 && options.legacyFilePath && existsSync(options.legacyFilePath)) {
    const raw = JSON.parse(readFileSync(options.legacyFilePath, "utf8")) as Record<string, string>;
    const insertLegacy = db.prepare(`
      INSERT OR IGNORE INTO charging_usernames (username, account_id, updated_at_ms)
      VALUES (?, ?, ?)
    `);
    const nowMs = Date.now();
    for (const [rawUsername, accountId] of Object.entries(raw)) {
      if (typeof accountId === "string" && accountId.trim() !== "") {
        insertLegacy.run(normalizeUsername(rawUsername), accountId, nowMs);
      }
    }
  }

  const findByUsernameStmt = db.prepare(
    "SELECT account_id FROM charging_usernames WHERE username = ?",
  );
  const findByAccountStmt = db.prepare(
    "SELECT username FROM charging_usernames WHERE account_id = ?",
  );
  const deleteByAccountStmt = db.prepare("DELETE FROM charging_usernames WHERE account_id = ?");
  const insertStmt = db.prepare(`
    INSERT INTO charging_usernames (username, account_id, updated_at_ms)
    VALUES (?, ?, ?)
  `);

  return {
    claim(accountId, rawUsername) {
      const username = normalizeUsername(rawUsername);
      const existingOwner = findByUsernameStmt.get(username) as
        | { account_id?: string }
        | undefined;
      if (existingOwner?.account_id !== undefined && existingOwner.account_id !== accountId) {
        throw new InvalidChargingRequestError("That username is taken");
      }
      db.exec("BEGIN IMMEDIATE;");
      try {
        deleteByAccountStmt.run(accountId);
        insertStmt.run(username, accountId, Date.now());
        db.exec("COMMIT;");
      } catch (error) {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // Ignore rollback failure if transaction already aborted.
        }
        throw error;
      }
      return username;
    },
    release(accountId) {
      deleteByAccountStmt.run(accountId);
    },
    findAccountId(username) {
      const row = findByUsernameStmt.get(username) as { account_id?: string } | undefined;
      return row?.account_id;
    },
    findUsername(accountId) {
      const row = findByAccountStmt.get(accountId) as { username?: string } | undefined;
      return row?.username;
    },
  };
}
