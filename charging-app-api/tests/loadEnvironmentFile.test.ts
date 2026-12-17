import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { loadEnvironmentFileIfPresent } from "../src/config/loadEnvironmentFile";

const VARIABLE = "CHARGING_APP_API_TEST_VARIABLE";
const temporaryDirectories: string[] = [];

afterEach(() => {
  delete process.env[VARIABLE];
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function writeEnvironmentFile(contents: string): string {
  const directory = mkdtempSync(join(tmpdir(), "charging-app-api-"));
  temporaryDirectories.push(directory);
  const filePath = join(directory, ".env");
  writeFileSync(filePath, contents);
  return filePath;
}

test("loads variables from the file", () => {
  expect(loadEnvironmentFileIfPresent(writeEnvironmentFile(`${VARIABLE}=from-file\n`))).toBe(true);
  expect(process.env[VARIABLE]).toBe("from-file");
});

test("keeps variables that are already set", () => {
  process.env[VARIABLE] = "from-environment";
  loadEnvironmentFileIfPresent(writeEnvironmentFile(`${VARIABLE}=from-file\n`));
  expect(process.env[VARIABLE]).toBe("from-environment");
});

test("does nothing when there is no file", () => {
  expect(loadEnvironmentFileIfPresent(join(tmpdir(), "does-not-exist", ".env"))).toBe(false);
});
